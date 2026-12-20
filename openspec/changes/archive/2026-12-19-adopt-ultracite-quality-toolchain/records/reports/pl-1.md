# PL-1 — lint policy, measured debt and pending verifier

**Base:** The worktree began at `4684600c9`; after `git fetch origin chore/AL-2728-quality-toolchain`, the fetched head was `6013f3fd22161d1fea30dafcd12676c1f31cfa80`, without “record the ESLint parity list”. I detached at that commit, applied `patches/pl-0.patch` unstaged, and installed the frozen lockfile. All counts below are that base **with the PL-0 and PL-1 overlays**, not a claim about the pristine commit. Native Windows, Node 24.22.3, Bun 1.4.3; `CORE_LINT_PARALLEL=1`. No commit, push, package change, suppression, product edit or server.

**Result:** 93,883 diagnostics with all policy rules enabled; 93,870 new-policy diagnostics in 833 pending entries (297 rules). With pending applied the launcher reports **only 13 incumbent-rule findings**, with exactly the same six rule/workspace/profile rows as the all-on audit. This is deliberately a red cutover, not a clean release. The verified counts file is `proposed/lint-counts.json`; the deployable patch is `patches/pl-1.patch` (both paths relative to the A1 handoff directory).

## Files

- Modified `oxlint.config.mts`: one entry config, scoped presets, Core adaptations, literal incumbent scopes, no-program fixture override, final pending overrides.
- Added `tooling/quality/pending.json`: the only temporary rule-debt list. Counts are measured inventory, not ceilings or accepted-error suppressions.
- Added `scripts/verify/lint-pending.mts`: validates input and audit output; groups findings by rule, workspace and profile; re-enables pending rules for proof; checks membership, incumbent protection, stale entries and merge-base no-growth. Malformed input or an unusable audit/base fails closed with exit 2. Missing pending is valid at retirement.
- Added `tests/unit/scripts/quality-lint-pending.test.ts`: malformed, clean, scope-change and protected-rule controls; classification; pinned native typed-rule catalogue; isolated runs of the real launcher/config.
- Outside the worktree: this report; `patches/pl-1.patch`; `proposed/lint-counts.json`; `proposed/pl-1-program-inventory.json`. PL-0's four path families remain unstaged and are **not** in the PL-1 patch. Stage PL-0 separately before applying this patch.

## Counts

`node tooling/quality/lint.mts --typed --format json` via pinned TSRS. Audit mode sets `CORE_LINT_AUDIT_PENDING=1`; it bypasses **only** the temporary pending off-switch, not the designed language/framework scopes or vendor exceptions. Count one per diagnostic, not per source line or label. Normalize Windows path separators. Prefer the native rule URL for canonical plugin IDs (particularly React hooks); use `plugin(rule)` for JS-plugin diagnostics. The 4,352 scanned files yielded 1,327 nonempty triples, 301 reporting rule IDs. Engine summary `number_of_rules=723` is not a count of failing rules. Profile totals: **27,707 product; 58,626 tests; 7,550 scripts/other**. Workspace is `apps/<name>`, `packages/<name>`, `tooling/<name>`, a top-level area (e.g. `tests`), or `(root)` for a root file. Test paths/suffixes take precedence over product; remaining non-app/package files, including root tooling/config, are in the scripts/other reporting bucket.

`--counts` reproduces the proposed JSON including command, Git HEAD and sorted triples. Independent regeneration matched byte-for-byte (SHA-256 `33fdbc3275b522805fe1db7662bccbc418f98f7f65a6cf9f648e02f11d1acc45`). This is a measurement, not a second no-growth ledger; regenerate on the integrated tree, whose HEAD, files and counts can differ.

### Top 30 rule × workspace × profile results

| Rank | Rule                                                  | Workspace              | Profile | Findings |
| ---- | ----------------------------------------------------- | ---------------------- | ------- | -------- |
| 1    | `anti-slop/require-readable-spacing`                  | `tests`                | tests   | 22,877   |
| 2    | `anti-slop/require-readable-spacing`                  | `scripts`              | scripts | 4,594    |
| 3    | `anti-slop/require-readable-spacing`                  | `packages/api`         | product | 4,319    |
| 4    | `anti-slop/require-readable-spacing`                  | `apps/admin`           | product | 3,930    |
| 5    | `anti-slop/require-safety-comment-for-type-assertion` | `tests`                | tests   | 2,872    |
| 6    | `eslint/curly`                                        | `tests`                | tests   | 2,617    |
| 7    | `typescript/no-non-null-assertion`                    | `tests`                | tests   | 2,441    |
| 8    | `typescript/no-unsafe-member-access`                  | `tests`                | tests   | 2,274    |
| 9    | `typescript/no-unsafe-type-assertion`                 | `tests`                | tests   | 2,074    |
| 10   | `typescript/no-unsafe-assignment`                     | `tests`                | tests   | 1,873    |
| 11   | `unicorn/text-encoding-identifier-case`               | `tests`                | tests   | 1,595    |
| 12   | `eslint/curly`                                        | `scripts`              | scripts | 1,385    |
| 13   | `anti-slop/require-readable-spacing`                  | `packages/ui`          | product | 1,360    |
| 14   | `anti-slop/no-module-mocking`                         | `tests`                | tests   | 1,265    |
| 15   | `vitest/prefer-expect-resolves`                       | `tests`                | tests   | 1,120    |
| 16   | `vitest/consistent-test-it`                           | `tests`                | tests   | 1,024    |
| 17   | `anti-slop/require-readable-spacing`                  | `apps/factory-console` | product | 965      |
| 18   | `typescript/strict-void-return`                       | `tests`                | tests   | 953      |
| 19   | `vitest/valid-expect`                                 | `tests`                | tests   | 934      |
| 20   | `vitest/padding-around-test-blocks`                   | `tests`                | tests   | 904      |
| 21   | `anti-slop/no-unsafe-dictionary-type`                 | `tests`                | tests   | 827      |
| 22   | `eslint/curly`                                        | `apps/admin`           | product | 794      |
| 23   | `typescript/no-unsafe-call`                           | `tests`                | tests   | 722      |
| 24   | `eslint/curly`                                        | `packages/api`         | product | 607      |
| 25   | `unicorn/numeric-separators-style`                    | `tests`                | tests   | 566      |
| 26   | `anti-slop/require-readable-spacing`                  | `apps/factory-console` | tests   | 527      |
| 27   | `anti-slop/require-safety-comment-for-type-assertion` | `packages/api`         | product | 518      |
| 28   | `anti-slop/require-readable-spacing`                  | `packages/eve-runtime` | product | 485      |
| 29   | `anti-slop/require-readable-spacing`                  | `apps/missionary`      | product | 462      |
| 30   | `vitest/no-standalone-expect`                         | `tests`                | tests   | 430      |

Top 30: **67,314**. Other 1,297 nonempty triples: **26,569**. All 1,327: **93,883**. Ties are ordered by rule, workspace, then profile.

### Workspace totals

| Workspace               | Product    | Tests      | Scripts/other | Total      |
| ----------------------- | ---------- | ---------- | ------------- | ---------- |
| `(root)`                | 0          | 0          | 151           | 151        |
| `.oss-scanner`          | 0          | 0          | 16            | 16         |
| `apps/admin`            | 7,892      | 0          | 0             | 7,892      |
| `apps/donor`            | 862        | 0          | 0             | 862        |
| `apps/factory-console`  | 2,009      | 1,000      | 0             | 3,009      |
| `apps/missionary`       | 934        | 0          | 0             | 934        |
| `packages/api`          | 8,745      | 774        | 0             | 9,519      |
| `packages/auth`         | 483        | 127        | 0             | 610        |
| `packages/config`       | 97         | 0          | 0             | 97         |
| `packages/database`     | 810        | 0          | 0             | 810        |
| `packages/email`        | 252        | 0          | 0             | 252        |
| `packages/env`          | 111        | 0          | 0             | 111        |
| `packages/eve-runtime`  | 819        | 0          | 0             | 819        |
| `packages/graphql`      | 286        | 0          | 0             | 286        |
| `packages/lib`          | 673        | 0          | 0             | 673        |
| `packages/missionary`   | 409        | 0          | 0             | 409        |
| `packages/mock-data`    | 81         | 0          | 0             | 81         |
| `packages/ui`           | 3,244      | 0          | 0             | 3,244      |
| `scripts`               | 0          | 0          | 7,204         | 7,204      |
| `tests`                 | 0          | 56,725     | 0             | 56,725     |
| `tooling/eslint-config` | 0          | 0          | 87            | 87         |
| `tooling/quality`       | 0          | 0          | 92            | 92         |
| **Total**               | **27,707** | **58,626** | **7,550**     | **93,883** |

## Protected cutover findings

| Rule                    | Workspace         | Profile | Findings |
| ----------------------- | ----------------- | ------- | -------- |
| `import/no-duplicates`  | `packages/ui`     | product | 2        |
| `react/exhaustive-deps` | `apps/admin`      | product | 1        |
| `react/purity`          | `apps/admin`      | product | 4        |
| `react/purity`          | `apps/donor`      | product | 3        |
| `react/purity`          | `apps/missionary` | product | 2        |
| `react/refs`            | `apps/donor`      | product | 1        |

**LC-1 repair locations** (one row per diagnostic; the first labeled span is shown).

| Rule                    | First reported location                                                                                    |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| `import/no-duplicates`  | `packages/ui/components/primitives/motion-preset.tsx:3:34`                                                 |
| `import/no-duplicates`  | `packages/ui/components/primitives/ripple-button.tsx:3:34`                                                 |
| `react/exhaustive-deps` | `apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/relationship-filter-options.ts:119:24` |
| `react/purity`          | `apps/admin/app/(app)/crm/giving-by-year-chart.tsx:164:42`                                                 |
| `react/purity`          | `apps/admin/features/support-hub/components/settings/automations/AutomationRuleForm.tsx:127:37`            |
| `react/purity`          | `apps/admin/features/support-hub/components/settings/automations/AutomationRuleForm.tsx:128:18`            |
| `react/purity`          | `apps/admin/features/support-hub/hooks/use-support-stats.ts:35:55`                                         |
| `react/purity`          | `apps/donor/app/(dashboard)/donor-dashboard/history/page-content.tsx:329:44`                               |
| `react/purity`          | `apps/donor/app/(dashboard)/donor-dashboard/wallet/page-client.tsx:162:15`                                 |
| `react/purity`          | `apps/donor/features/donor/components/donor-dashboard-main-body.tsx:408:32`                                |
| `react/purity`          | `apps/missionary/app/analytics/page-client.tsx:158:35`                                                     |
| `react/purity`          | `apps/missionary/app/tasks/page-client.tsx:864:17`                                                         |
| `react/refs`            | `apps/donor/app/(public)/(solid)/checkout/checkout-client.tsx:2342:61`                                     |

No parity rule may be pending, even outside its original workspace. No bridge or historical ESLint count was added to this table. Product code is untouched; LC-1 owns the repairs.

## Policy and profile decisions

- Start from the pinned Ultracite core/anti-slop presets, retaining their upstream env and ignores; keep ESLint disable directives separate. The adaptation block is applied after the scoped presets. Section 4.2's four off-groups are distinguished in the config: behavior-changing rewrites with no demonstrated defect; Core conventions; arbitrary metrics/style; rules that weaken tests. The configured alternatives preserve nullable boolean/string, not nullable number; primitive coalescing exceptions; arrow shorthand returning void; no floating promise even after `void`; always `return await`; `object-shorthand` constructor exception; the PL-0 `ban-ts-comment` scope allows described `@ts-expect-error`, not `@ts-ignore`. `no-use-before-define` preserves the preset's `variables:false` and adds only `classes:false`; `eqeqeq` permits the nullish idiom.
- Reset mapped preset rule names in the shared block, then restore the union of PL-0's actual globs with their relevant options. `no-var`, `prefer-const`, `prefer-rest-params`, `prefer-spread`: TS only in their recorded areas. `no-unused-vars`, `no-explicit-any`: JS only there; the latter is deliberately **not** widened to TS although a JS parser has no annotation to report. Root-staged `exhaustive-deps` retains its package/tooling reach. Incumbent `*.config.mjs` exclusions and the nine exact data-grid hook-list exceptions are retained. New rules do not apply to those nine vendor files; other incumbent rules do. Import restrictions and their file-specific exceptions are **reserved for PL-2**, not claimed implemented.
- JSX and accessibility checks apply to JSX in `apps`, `packages`, `tests`; non-JSX React checks apply to their TypeScript, with literal PL-0 overrides taking precedence. Next applies to the four named apps (root-relative `settings.next.rootDir`). `react/no-danger` and `react/incompatible-library` are explicitly enabled in their framework scopes. Five Query checks run on TS via the JS plugin (`exhaustive-deps`, `no-unstable-deps`, `stable-query-client`, `infinite-query-property-order`, `mutation-property-order`). The two type-sensitive Query bridge rules and six shadcn bridge rules are not claimed by Oxlint. Rules that do not use type information, such as the anti-slop Reflect check, remain active in JS; the existing backend test explicitly requires that. Do not widen typed rules to JS.
- The Vitest preset follows the runner's four include families, excluding e2e. Playwright recommended runs only on specs/tests in the three actual roots and uses the `test`/`expect` aliases. Missing awaits include page locator methods; conditional, not blanket, skips are permitted. The catalog below gives the reason on **each** scoped rule. Defect and promise checks remain eligible across tests and scripts when they have a TS program, regardless of existing finding count.
- Profile exemption: `anti-slop/no-unknown-parameters` is off for tests because negative-test helpers must accept invalid boundary values; it is off for operational scripts/tooling because CLI, subprocess and filesystem decoders receive genuinely untrusted inputs. This does not permit an unknown return, an assertion, or removal of a validator. The preset test override for `no-empty-function` allows deliberate no-op test doubles, without turning the rule off for production or script code. Global ignores document generated/managed/evidence paths; capability-registry is an intentionally failing native-compiler suite, not ordinary test debt. TS-3's no-program root-level Base UI fixture files lose **only** native type-aware rules, not syntax, framework or promise rules that do not need types. Their included siblings and nested specs remain typed.
- Bootstrap: >=100 findings for a rule splits it across the affected workspaces; a small rule affecting just one workspace also gets that one narrow entry. A small cross-workspace rule gets one rule-group task. 687 scoped and 146 global entries; 36 named `RS-*` owners. Repair owners, counts and scopes for **every entry** are below. A snapshot total may rise within a pending scope, as L5 specifies; it is neither a per-file allowance nor a threshold. Added or widened entries relative to the merge base fail. Deleting the final pending file turns the full policy back on. On repair, supply a failing seed against the real config for the removed entry; do not use a new ignore to satisfy the verifier.

### Anti-slop: refreshed §4.1

| Rule (`anti-slop/`)                         | Product    | Tests      | Scripts/other | Total      | Before pending                                  | Repair / reason                                                                                      |
| ------------------------------------------- | ---------- | ---------- | ------------- | ---------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `no-array-filter-map`                       | 40         | 38         | 4             | 82         | JS/TS, all profiles                             | Do not fuse callbacks if indices, evaluation order or side effects change.                           |
| `no-chained-type-assertions`                | 85         | 239        | 0             | 324        | TS, all profiles                                | Fix the declaration. Preserve exact decimal strings in financial paths.                              |
| `no-conditional-empty-object-spread`        | 78         | 41         | 34            | 153        | JS/TS, all profiles                             | Preserve key order and absent keys versus explicitly present undefined.                              |
| `no-known-value-widening`                   | 272        | 350        | 13            | 635        | TS, all profiles                                | Prefer the owned return type or satisfies; do not remove runtime validation.                         |
| `no-module-mocking`                         | 0          | 1,301      | 0             | 1,301      | JS/TS, all profiles                             | Move behavior tests to a stable seam; never evade detection or mock away the behavior.               |
| `no-object-parameters`                      | 2          | 16         | 0             | 18         | TS, all profiles                                | Describe the required capabilities of trusted objects, not wire data.                                |
| `no-reduce-accumulator-copy`                | 0          | 0          | 0             | 0          | JS/TS, all profiles                             | Keep initialization, output shape and callback order; prove coverage on a failing seed.              |
| `no-reflect-apply`                          | 0          | 11         | 0             | 11         | JS/TS, all profiles                             | Preserve the receiver, argument list, argument order and proxy behavior.                             |
| `no-reflect-get`                            | 0          | 17         | 0             | 17         | JS/TS, all profiles                             | Preserve the receiver, getter evaluation and proxy behavior.                                         |
| `no-runtime-typeof`                         | 847        | 331        | 32            | 1,210      | TS, all profiles                                | Decode at a boundary. Keep checks on unknown, any and I/O; type guards remain allowed.               |
| `no-shape-in-symbol-names`                  | 60         | 81         | 2             | 143        | JS/TS, all profiles                             | Rename owned symbols only, not external wire keys or library props.                                  |
| `no-unknown-parameters`                     | 423        | 0          | 0             | 423        | TS; off in tests and `scripts/**`, `tooling/**` | Use precise trusted inputs; CLI/filesystem decoders and negative-test helpers need untrusted inputs. |
| `no-unknown-returns`                        | 73         | 148        | 1             | 222        | TS, all profiles                                | Decode at the boundary rather than hiding an unknown result.                                         |
| `no-unknown-type-aliases`                   | 0          | 0          | 0             | 0          | TS, all profiles                                | Use an owned shape or validated boundary type; prove on a failing seed.                              |
| `no-unsafe-dictionary-type`                 | 476        | 900        | 16            | 1,392      | TS, all profiles                                | Use an owned value type, validated recursive JSON, or an appropriate Map.                            |
| `no-widen-then-assert`                      | 0          | 0          | 0             | 0          | TS, all profiles                                | Fix the original type rather than introducing a disguised cast; prove on a failing seed.             |
| `require-readable-spacing`                  | 13,252     | 23,686     | 4,803         | 41,741     | JS/TS, all profiles                             | Mechanical formatting pass only; do not mix behavioral changes into M1.                              |
| `require-safety-comment-for-type-assertion` | 1,254      | 3,026      | 14            | 4,294      | TS, all profiles                                | Remove unjustified casts; where sound but necessary, state the concrete safety argument.             |
| **Total**                                   | **16,862** | **30,185** | **4,919**     | **51,966** | —                                               | —                                                                                                    |

A zero is a measured count, not a proof of detection. No group is disabled because of its finding count in the underlying policy.

## PL-0 decisions and differences from the plan

- **F1 — recommend accepting a documented partial gap, not claiming equivalence.** PL-0's `tooling/quality/eslint-parity.json:2731` records `react/no-deprecated` as unmapped. The pinned React/React DOM 19.3.1 app exports omit `render`, `hydrate`, `unmountComponentAtNode`, `findDOMNode`, `createClass`, `PropTypes`, and the server `renderToNodeStream`; that reduces practical exposure, not the ability to write a legacy call. Keep incumbent `react/no-find-dom-node` and `react/no-render-return-value`, and explicitly enable `react/no-unsafe` with `checkAliases:true` in the four incumbent app/source families (`oxlint.config.mts:410`). Unused-return legacy render/hydrate/unmount calls and streaming/TestUtils/class-creation API uses are **not** fully covered. PL-0's parity test continues to expose the gap. Owner ratification is still required; do not represent the three rules as a complete replacement.
- **F2 — 0 raw findings / 1,098 files / 0 fatal parse errors.** Incumbent ESLint with the four actual config files/cwds/targets from `tooling/eslint-config/lint.mjs:57`; restrict `ruleFilter` to `react-hooks/preserve-manual-memoization`, keep normal inline behavior and do not apply the suppression ledger. Admin 0/749 files; donor 0/150; factory-console 0/69; missionary 0/130. Exit 0, 318.35 s. The mapped Oxlint rule stays enabled where PL-0 records it (`tooling/quality/eslint-parity.json:2213`). This is measured non-reporting, not positive seed equivalence. Reproducer: for each app call `lintInvocation` with its manifest lint targets, instantiate `new ESLint({cwd: invocation.cwd, overrideConfigFile: invocation.configFile, ruleFilter: ({ruleId}) => ruleId === "react-hooks/preserve-manual-memoization"})`, run `lintFiles` on the app's resolved absolute targets, count `ruleId` matches and `fatalErrorCount`. Factory Console targets are `src tests next.config.ts playwright.config.ts vitest.config.ts`; the other three target `.`.
- **F3–F7:** no `nextjs/no-html-link-for-pages` finding on this tree despite the engines' different handling of nested URLs. Preserve literal TS/JS globs (`tooling/eslint-config/base.mjs:107`), the root's `react-hooks/exhaustive-deps` reach (`eslint.config.mjs:33`), and its vendored exception (`eslint.config.mjs:110`). New test/script checks on previously unlinted areas are not incumbent parity. PL-2 owns path-specific import tiers and motion/health exceptions; no generic replacement was slipped in here. `design.md:524` also assigns framework smoke and import-tier cases to PL-2; integrate its additional controls without losing PL-0 scope.
- **Plan vs reality:** the prior plan did not anticipate F1/F2. L2's wording about JS-plugin rules (`design.md:128`) cannot mean disable _all_ syntax-capable JS plugins in JS: the pre-existing TSRS JS control (`tests/unit/scripts/quality-tsrs-backend.test.ts:162`) requires the bundled Reflect diagnostic. The active fixture program only includes selected root entries (`tests/fixtures/base-ui-compliance/tsconfig.json:18`); disabling all checks or the whole directory would discard real coverage. Native Oxlint aliases some displayed codes (e.g. `eslint-plugin-react-hooks`); the counted native rule URL avoids creating bogus pending IDs. The verifier's registry is a union across distinct active profiles, so Vitest's `no-empty-function:off` does not erase the production rule. Section 4.1's old counts are historical; use the measured table above.

## Commands, controls and limits

- `git fetch origin chore/AL-2728-quality-toolchain`; `git checkout --detach 6013f3fd2`; `git apply <A1>/patches/pl-0.patch`; `bun install --frozen-lockfile` — successful; install 1,976 packages, 93.96 s. No new dependency.
- All-on: `CORE_LINT_PARALLEL=1 CORE_LINT_AUDIT_PENDING=1 node tooling/quality/lint.mts --typed --format json` — exit 1, 37.144 s; **4,836,196,352 bytes peak process-tree committed memory** (Windows Job Object `PeakJobMemoryUsed`, not per-process RSS; launcher placed into the job before it began running), stderr empty. Preliminary pre-fix audit: 93,990 findings in 54.751 s (3,506,970,624 bytes peak commit); not used to populate pending.
- Normal: `CORE_LINT_PARALLEL=1 node tooling/quality/lint.mts --typed --format json` — exit 1, 24.821 s. Independent canonical triple comparison with all-on filtered to the PL-0 protected set: exit 0, 13 diagnostics, zero extra/missing rows.
- `node scripts/verify/lint-pending.mts --base origin/chore/AL-2728-quality-toolchain` — exit 0, 36.537 s, 833 entries against a fresh all-on typed audit; initial-file bootstrap for this base. `node scripts/verify/lint-pending.mts --counts` — exit 0, 33.130 s; exact byte comparison with `proposed/lint-counts.json` passed. Default local base is `origin/develop` (as in `scripts/verify/ci-build-policy.mjs:186`), not `HEAD` self-comparison; for PRs it is `origin/$GITHUB_BASE_REF`. Explicit `--base` takes precedence.
- TDD: first test failed on the missing verifier; then the old preset incorrectly enforced `no-var` in a JS seed. New regression controls failed on lost product `no-empty-function` and a typed diagnostic leaking into both program/no-program fixture seeds (2 instead of 1); green after fixing the scopes. Unresolvable base initially exposed a circular top-level await (exit 13); fixed and covered: command fails closed with exit 2 and the Git error. Focused pending suite: 20/20, 7.623 s wall. The isolated root-config test proves root-only and per-app pending levels, JS/TS incumbent family separation, and syntax/typed distinction; native rule catalogue compared against all no-program disables.
- `bunx vitest run --maxWorkers=1 tests/unit/scripts/quality-lint-pending.test.ts tests/unit/scripts/quality-lint-launcher.test.ts tests/unit/scripts/quality-tsrs-backend.test.ts tests/unit/scripts/quality-eslint-parity.test.ts tests/unit/scripts/quality-antislop-patch.test.ts` — exit 0, 74.104 s wall, five suites, **205 passed, 2 skipped**, no failures. No internet access in tests. Launcher/TSRS/canonical parity seeds use the actual pinned tools. The two skipped cases are not claimed as verified on this machine.
- `bunx prettier --check oxlint.config.mts tooling/quality/pending.json scripts/verify/lint-pending.mts tests/unit/scripts/quality-lint-pending.test.ts` — exit 0, 0.928 s; `bunx tsc -p tooling/tsconfig.json` — exit 0, 0.404 s; `bunx tsc -p scripts/tsconfig.json` — exit 0, 0.504 s.
- `node scripts/verify/typescript-programs.mts --check` — **exit 1, 56.586 s**, honest inventory drift. Same compiler-backed generator's exported `buildInventory()` + `serialize()` produced `proposed/pl-1-program-inventory.json` (exit 0, 82.404 s). 31 programs; tracked TS **4,247 → 4,251**, compiled **2,338 → 2,340**, lint-context **1,757 → 1,759** (one verifier and one test from each of PL-0/PL-1); other classes unchanged. The protected OpenSpec file was not edited. The in-tree `--check` cannot be called green until coordinator installation.
- Repo-wide product test, build, `ci:preflight`, full ESLint/Query/shadcn gates, Linux and release/cutover were not run; none is claimed. Only the requested typed root audits and scoped tools/suites ran. Subsequent repairs must demonstrate their rule on a native failing seed, not just a disappearing count.

### Final checks after the local-base change

- `node scripts/verify/lint-pending.mts` without `--base` — exit 0, 30.146 s, all 833 entries verified. Final `node scripts/verify/lint-pending.mts --counts` — exit 0, 27.308 s; exact SHA-256 match with `proposed/lint-counts.json`.
- `bunx vitest run --maxWorkers=1 tests/unit/scripts/quality-lint-pending.test.ts` — exit 0, 5.743 s, 20/20 passed. This reruns one of the five suites above, not 20 extra tests. Touched-file Prettier check — exit 0, 0.657 s. `bunx tsc -p tooling/tsconfig.json` — exit 0, 0.336 s; `bunx tsc -p scripts/tsconfig.json` — exit 0, 0.491 s.
- `git diff --cached --check` and `git apply --reverse --check <A1>/patches/pl-1.patch` — both exit 0. Byte comparison with `git diff --cached --binary` succeeded. Exactly the four PL-1 paths are staged. Final patch: 144,752 bytes, SHA-256 `b481dcac2dd611a8e23b8d0074c41a782cd06bc6bd6646be2b6395a2bf518c88`. The report catalog was compared against all 686 exported policy IDs, and all 833 pending scopes, owners and counts against the staged JSON.

### Native verifier controls

| Control   | Fixture input                                                      | Exit | Wall seconds | Observed output                                                                                                 |
| --------- | ------------------------------------------------------------------ | ---- | ------------ | --------------------------------------------------------------------------------------------------------------- |
| valid     | Admin workspace has a real debugger statement; one positive count. | 0    | 17.200       | `1 pending scopes verified against typed lint`                                                                  |
| clean     | Same active rule, but the donor workspace has no such diagnostic.  | 1    | 14.188       | `Delete clean pending entry: eslint/no-debugger (apps/donor)`                                                   |
| unknown   | Nonexistent rule name with an otherwise valid entry.               | 1    | 15.981       | `Rule not in the policy: eslint/not-a-policy-rule (apps/admin)`                                                 |
| parity    | An incumbent rule in the pending file despite a seeded finding.    | 1    | 14.978       | `Parity rule cannot be pending: eslint/no-var (apps/admin)`                                                     |
| malformed | Entry count is zero; the schema requires a positive integer.       | 2    | 0.251        | `Malformed pending entry 1: {"rule":"eslint/no-debugger","workspace":"apps/admin","task":"RS-admin","count":0}` |

Pure verifier controls additionally reject malformed/overlapping rows, invalid wildcard/traversal workspaces, empty audits, unclassifiable diagnostics and widening a workspace into all workspaces. Removal/narrowing succeeds; corrupt setup never reads as a clean audit. The actual CLI control fixture uses a temporary project and the real launcher/config/backend; its Git base is read-only. Nothing is modified in a product workspace.

## Edits for the coordinator

1. Integrate PL-0 first and apply `patches/pl-1.patch`. Four exact files in PL-1. No change to the launcher is needed. Install `proposed/lint-counts.json` as `openspec/changes/adopt-ultracite-quality-toolchain/lint-counts.json` (regenerate at your actual checkpoint with `node scripts/verify/lint-pending.mts --counts` and compare before recording; branch/overlay changes are material). Update design §4.1's historical counts/scope from the anti-slop table; keep the F1/F2 qualifications explicit.
2. With all incoming TS files present, run `node scripts/verify/typescript-programs.mts --write`, then `node scripts/verify/typescript-programs.mts --check`. The scratch inventory is the precise candidate for **only** this PL-0+PL-1 overlay; prefer fresh generation on a combined branch. Do not install the old inventory and call the drift resolved.
3. Add to root `package.json` scripts: `"verify:lint-pending": "node scripts/verify/lint-pending.mts"`. In `scripts/verify/ci-preflight.mjs` immediately after the lint stage add `{ id: "verify-lint-pending", script: "verify:lint-pending" }`; use `--base <target-ref>` for differently stacked local work. `origin/develop` must exist for local preflight. Include the stage in any fixed preflight order/contract tests.
4. In `.github/workflows/ci.yml`'s lint job (checkout already has `fetch-depth: 0`), run `node scripts/verify/lint-pending.mts --base "$PENDING_BASE"` after lint. Provide `PENDING_BASE` from the PR base SHA, merge group's `base_sha`, or push's `before` SHA (on a first push supply the known branch parent; do not silently compare HEAD to itself). Fetch the base or fail the setup explicitly. Wire it so a parity failure doesn't disguise an unrun pending check. No CLI/hook/CI changes are included here. These are deliberate live audits, not a new suppression ledger.
5. PL-2 must deliver the actual `no-restricted-imports` options by path/tier and their positive/negative controls. LC-1 must repair the listed 13 findings, recheck reviewed F1/F2 disposition, integrate the two ESLint bridges, remeasure on the merged tree and then flip the lint gates. Do **not** make those 13 pending. Use §4.5 preservation tests, especially for money/tenant boundaries, before changing behavior.

## Open questions

Owner decision: accept the F1 partial coverage and the F2 zero-on-the-real-tree evidence, or keep a narrowly scoped incumbent check until stronger coverage exists. No zero-finding or positive-coverage claim is implied for the six bridge rules. PL-2 import tiers and the 13 LC-1 repairs remain genuine integration dependencies.

## Rule catalog and pending entries

### Catalog: effective scope before pending

**686 policy IDs**, including 60 protected IDs and one protected import rule reserved for PL-2. “Measured” is the pre-pending count, not a parity claim or an exemption. Six shadcn and two Query bridge rules do not belong to this catalog. Use the §4.2 adaptation groups above and in the config for rules intentionally disabled by policy, not pending.

Framework JSX means `.tsx`/`.jsx` in `apps`, `packages`, `tests`; framework TS means `.ts`/`.tsx`/`.mts`/`.cts` there. “Four apps” means admin, donor, factory-console, missionary. Vitest uses the four include globs in `oxlint.config.mts:378` minus the three Playwright roots. “Program only” removes only the no-program Base UI fixtures; the explicitly included siblings retain their program. All scopes are subject to source ignores and the nine-file vendor rule described above.

For P1–P7, preserve the following unions from the PL-0 manifest literally, also excluding `**/*.config.mjs`. The named rows below reference these sets; inspecting file extensions matters.

| PL-0 set | Glob union                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1       | `apps/admin/**`; `apps/donor/**`; `apps/factory-console/next.config.ts`; `apps/factory-console/playwright.config.ts`; `apps/factory-console/src/**`; `apps/factory-console/tests/**`; `apps/factory-console/vitest.config.ts`; `apps/missionary/**`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| P2       | `apps/admin/**`; `apps/donor/**`; `apps/factory-console/**`; `apps/factory-console/next.config.ts`; `apps/factory-console/playwright.config.ts`; `apps/factory-console/src/**`; `apps/factory-console/tests/**`; `apps/factory-console/vitest.config.ts`; `apps/missionary/**`; `packages/api/**`; `packages/api/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/auth/**`; `packages/auth/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/config/**`; `packages/config/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/database/**`; `packages/database/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/email/**`; `packages/email/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/env/**`; `packages/env/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/eve-runtime/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/eve-runtime/agent/**`; `packages/eve-runtime/evals/**`; `packages/eve-runtime/src/**`; `packages/graphql/**`; `packages/graphql/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/lib/**`; `packages/lib/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/missionary/**`; `packages/mock-data/**`; `packages/mock-data/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/ui/**`; `tooling/eslint-config/**/*.{cjs,js,jsx,mjs,ts,tsx}`                                                                                                                                                                                                                        |
| P3       | `apps/admin/**/*.{cjs,js,jsx,mjs}`; `apps/donor/**/*.{cjs,js,jsx,mjs}`; `apps/factory-console/**/*.{cjs,js,jsx,mjs}`; `apps/factory-console/src/**/*.{cjs,js,jsx,mjs}`; `apps/factory-console/tests/**/*.{cjs,js,jsx,mjs}`; `apps/missionary/**/*.{cjs,js,jsx,mjs}`; `packages/api/**/*.{cjs,js,jsx,mjs}`; `packages/auth/**/*.{cjs,js,jsx,mjs}`; `packages/config/**/*.{cjs,js,jsx,mjs}`; `packages/database/**/*.{cjs,js,jsx,mjs}`; `packages/email/**/*.{cjs,js,jsx,mjs}`; `packages/env/**/*.{cjs,js,jsx,mjs}`; `packages/eve-runtime/**/*.{cjs,js,jsx,mjs}`; `packages/eve-runtime/agent/**/*.{cjs,js,jsx,mjs}`; `packages/eve-runtime/evals/**/*.{cjs,js,jsx,mjs}`; `packages/eve-runtime/src/**/*.{cjs,js,jsx,mjs}`; `packages/graphql/**/*.{cjs,js,jsx,mjs}`; `packages/lib/**/*.{cjs,js,jsx,mjs}`; `packages/missionary/**/*.{cjs,js,jsx,mjs}`; `packages/mock-data/**/*.{cjs,js,jsx,mjs}`; `packages/ui/**/*.{cjs,js,jsx,mjs}`; `tooling/eslint-config/**/*.{cjs,js,jsx,mjs}`                                                                                                                                                                                                                                                                                                                                                                                                                 |
| P4       | `apps/admin/**`; `apps/donor/**`; `apps/factory-console/**`; `apps/factory-console/next.config.ts`; `apps/factory-console/playwright.config.ts`; `apps/factory-console/src/**`; `apps/factory-console/tests/**`; `apps/factory-console/vitest.config.ts`; `apps/missionary/**`; `packages/api/**`; `packages/api/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/auth/**`; `packages/auth/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/config/**`; `packages/config/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/database/**`; `packages/database/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/email/**`; `packages/email/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/env/**`; `packages/env/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/eve-runtime/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/eve-runtime/agent/**`; `packages/eve-runtime/evals/**`; `packages/eve-runtime/src/**`; `packages/graphql/**`; `packages/graphql/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/lib/**`; `packages/lib/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/missionary/**`; `packages/missionary/**/*.{cjs,js,jsx,mjs}`; `packages/mock-data/**`; `packages/mock-data/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/ui/**`; `tooling/eslint-config/**/*.{cjs,js,jsx,mjs,ts,tsx}`                                                                                                                                                                           |
| P5       | `apps/admin/**/*.{cts,mts,ts,tsx}`; `apps/donor/**/*.{cts,mts,ts,tsx}`; `apps/factory-console/**/*.{cts,mts,ts,tsx}`; `apps/factory-console/next.config.ts`; `apps/factory-console/playwright.config.ts`; `apps/factory-console/src/**/*.{cts,mts,ts,tsx}`; `apps/factory-console/tests/**/*.{cts,mts,ts,tsx}`; `apps/factory-console/vitest.config.ts`; `apps/missionary/**/*.{cts,mts,ts,tsx}`; `packages/api/**/*.{cts,mts,ts,tsx}`; `packages/api/**/*.{ts,tsx}`; `packages/auth/**/*.{cts,mts,ts,tsx}`; `packages/auth/**/*.{ts,tsx}`; `packages/config/**/*.{cts,mts,ts,tsx}`; `packages/config/**/*.{ts,tsx}`; `packages/database/**/*.{cts,mts,ts,tsx}`; `packages/database/**/*.{ts,tsx}`; `packages/email/**/*.{cts,mts,ts,tsx}`; `packages/email/**/*.{ts,tsx}`; `packages/env/**/*.{cts,mts,ts,tsx}`; `packages/env/**/*.{ts,tsx}`; `packages/eve-runtime/**/*.{ts,tsx}`; `packages/eve-runtime/agent/**/*.{cts,mts,ts,tsx}`; `packages/eve-runtime/evals/**/*.{cts,mts,ts,tsx}`; `packages/eve-runtime/src/**/*.{cts,mts,ts,tsx}`; `packages/graphql/**/*.{cts,mts,ts,tsx}`; `packages/graphql/**/*.{ts,tsx}`; `packages/lib/**/*.{cts,mts,ts,tsx}`; `packages/lib/**/*.{ts,tsx}`; `packages/missionary/**/*.{cts,mts,ts,tsx}`; `packages/mock-data/**/*.{cts,mts,ts,tsx}`; `packages/mock-data/**/*.{ts,tsx}`; `packages/ui/**/*.{cts,mts,ts,tsx}`; `tooling/eslint-config/**/*.{ts,tsx}` |
| P6       | `apps/admin/**/*.{cts,js,jsx,mjs,mts,ts,tsx}`; `apps/donor/**/*.{cts,js,jsx,mjs,mts,ts,tsx}`; `apps/factory-console/next.config.ts`; `apps/factory-console/playwright.config.ts`; `apps/factory-console/src/**/*.{cts,js,jsx,mjs,mts,ts,tsx}`; `apps/factory-console/tests/**/*.{cts,js,jsx,mjs,mts,ts,tsx}`; `apps/factory-console/vitest.config.ts`; `apps/missionary/**/*.{cts,js,jsx,mjs,mts,ts,tsx}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| P7       | `apps/admin/**`; `apps/donor/**`; `apps/factory-console/**`; `apps/factory-console/next.config.ts`; `apps/factory-console/playwright.config.ts`; `apps/factory-console/src/**`; `apps/factory-console/tests/**`; `apps/factory-console/vitest.config.ts`; `apps/missionary/**`; `packages/api/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/auth/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/config/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/database/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/email/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/env/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/eve-runtime/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/graphql/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/lib/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/missionary/**`; `packages/mock-data/**/*.{cjs,js,jsx,mjs,ts,tsx}`; `packages/ui/**`; `tooling/eslint-config/**/*.{cjs,js,jsx,mjs,ts,tsx}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

| Canonical rule                                               | Before pending                            | Why / profile decision                                                                                                    | Measured |
| ------------------------------------------------------------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------- |
| `anti-slop/no-array-filter-map`                              | JS/TS, all profiles                       | Same repair rationale as §4.1 above; no test or script exemption.                                                         | 82       |
| `anti-slop/no-chained-type-assertions`                       | TS, all profiles                          | Same repair rationale as §4.1 above; no test or script exemption.                                                         | 324      |
| `anti-slop/no-conditional-empty-object-spread`               | JS/TS, all profiles                       | Same repair rationale as §4.1 above; no test or script exemption.                                                         | 153      |
| `anti-slop/no-known-value-widening`                          | TS, all profiles                          | Same repair rationale as §4.1 above; no test or script exemption.                                                         | 635      |
| `anti-slop/no-module-mocking`                                | JS/TS, all profiles                       | Same repair rationale as §4.1 above; no test or script exemption.                                                         | 1,301    |
| `anti-slop/no-object-parameters`                             | TS, all profiles                          | Same repair rationale as §4.1 above; no test or script exemption.                                                         | 18       |
| `anti-slop/no-reduce-accumulator-copy`                       | JS/TS, all profiles                       | Same repair rationale as §4.1 above; no test or script exemption.                                                         | 0        |
| `anti-slop/no-reflect-apply`                                 | JS/TS, all profiles                       | Same repair rationale as §4.1 above; no test or script exemption.                                                         | 11       |
| `anti-slop/no-reflect-get`                                   | JS/TS, all profiles                       | Same repair rationale as §4.1 above; no test or script exemption.                                                         | 17       |
| `anti-slop/no-runtime-typeof`                                | TS, all profiles                          | Same repair rationale as §4.1 above; no test or script exemption.                                                         | 1,210    |
| `anti-slop/no-shape-in-symbol-names`                         | JS/TS, all profiles                       | Same repair rationale as §4.1 above; no test or script exemption.                                                         | 143      |
| `anti-slop/no-unknown-parameters`                            | TS; except test globs and scripts/tooling | Negative-test helpers and operational input decoders accept untrusted values. Other boundary validation remains in force. | 423      |
| `anti-slop/no-unknown-returns`                               | TS, all profiles                          | Same repair rationale as §4.1 above; no test or script exemption.                                                         | 222      |
| `anti-slop/no-unknown-type-aliases`                          | TS, all profiles                          | Same repair rationale as §4.1 above; no test or script exemption.                                                         | 0        |
| `anti-slop/no-unsafe-dictionary-type`                        | TS, all profiles                          | Same repair rationale as §4.1 above; no test or script exemption.                                                         | 1,392    |
| `anti-slop/no-widen-then-assert`                             | TS, all profiles                          | Same repair rationale as §4.1 above; no test or script exemption.                                                         | 0        |
| `anti-slop/require-readable-spacing`                         | JS/TS, all profiles                       | Same repair rationale as §4.1 above; no test or script exemption.                                                         | 41,741   |
| `anti-slop/require-safety-comment-for-type-assertion`        | TS, all profiles                          | Same repair rationale as §4.1 above; no test or script exemption.                                                         | 4,294    |
| `eslint/accessor-pairs`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 2        |
| `eslint/array-callback-return`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/arrow-body-style`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 60       |
| `eslint/block-scoped-var`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/constructor-super`                                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/curly`                                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 6,946    |
| `eslint/default-case`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 39       |
| `eslint/default-case-last`                                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/default-param-last`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 2        |
| `eslint/eqeqeq`                                              | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `eslint/for-direction`                                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/func-name-matching`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `eslint/func-names`                                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 17       |
| `eslint/getter-return`                                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/grouped-accessor-pairs`                              | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/guard-for-in`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/id-denylist`                                         | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/id-match`                                            | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/logical-assignment-operators`                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `eslint/max-classes-per-file`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 16       |
| `eslint/max-nested-callbacks`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-alert`                                            | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 2        |
| `eslint/no-array-constructor`                                | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `eslint/no-async-promise-executor`                           | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-caller`                                           | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-case-declarations`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `eslint/no-class-assign`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-compare-neg-zero`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-cond-assign`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-const-assign`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-constant-binary-expression`                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `eslint/no-constant-condition`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-constructor-return`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-control-regex`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 12       |
| `eslint/no-debugger`                                         | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-delete-var`                                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-div-regex`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 10       |
| `eslint/no-dupe-class-members`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-dupe-else-if`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-dupe-keys`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `eslint/no-duplicate-case`                                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-duplicate-imports`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 5        |
| `eslint/no-else-return`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `eslint/no-empty`                                            | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 12       |
| `eslint/no-empty-character-class`                            | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-empty-function`                                   | JS/TS except Vitest                       | Allow intentional no-op test doubles; production, e2e and scripts retain the check.                                       | 89       |
| `eslint/no-empty-pattern`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `eslint/no-empty-static-block`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-eq-null`                                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 113      |
| `eslint/no-eval`                                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-ex-assign`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-extend-native`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-extra-bind`                                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-extra-boolean-cast`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-extra-label`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-fallthrough`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-func-assign`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-global-assign`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-implicit-globals`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-implied-eval`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-import-assign`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-inner-declarations`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 7        |
| `eslint/no-invalid-regexp`                                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-irregular-whitespace`                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-iterator`                                         | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-label-var`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-labels`                                           | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-lone-blocks`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-lonely-if`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-loop-func`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 34       |
| `eslint/no-loss-of-precision`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-misleading-character-class`                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-multi-assign`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 14       |
| `eslint/no-multi-str`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-negated-condition`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 149      |
| `eslint/no-nested-ternary`                                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 454      |
| `eslint/no-new`                                              | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 3        |
| `eslint/no-new-func`                                         | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 3        |
| `eslint/no-new-native-nonconstructor`                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-new-wrappers`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 2        |
| `eslint/no-nonoctal-decimal-escape`                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-obj-calls`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-object-constructor`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-param-reassign`                                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 29       |
| `eslint/no-promise-executor-return`                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 85       |
| `eslint/no-proto`                                            | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `eslint/no-prototype-builtins`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-redeclare`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-regex-spaces`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 23       |
| `eslint/no-restricted-globals`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-restricted-imports`                               | PL-2                                      | Protected at bootstrap; the path-sensitive rule needs complete import tier options. Not enabled by PL-1.                  | 0        |
| `eslint/no-return-assign`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-script-url`                                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 26       |
| `eslint/no-self-assign`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-self-compare`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-sequences`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 32       |
| `eslint/no-setter-return`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-shadow`                                           | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 118      |
| `eslint/no-shadow-restricted-names`                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-sparse-arrays`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `eslint/no-template-curly-in-string`                         | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 233      |
| `eslint/no-this-before-super`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-throw-literal`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 4        |
| `eslint/no-unassigned-vars`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-unexpected-multiline`                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-unmodified-loop-condition`                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 4        |
| `eslint/no-unneeded-ternary`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-unreachable`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-unreachable-loop`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-unsafe-finally`                                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 6        |
| `eslint/no-unsafe-negation`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-unsafe-optional-chaining`                         | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 4        |
| `eslint/no-unused-expressions`                               | P4                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `eslint/no-unused-labels`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-unused-private-class-members`                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-unused-vars`                                      | P3                                        | The incumbent enables this family on JS only; do not broaden it to TS.                                                    | 0        |
| `eslint/no-use-before-define`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1,014    |
| `eslint/no-useless-backreference`                            | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-useless-call`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-useless-catch`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-useless-computed-key`                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-useless-concat`                                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 5        |
| `eslint/no-useless-constructor`                              | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-useless-escape`                                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 9        |
| `eslint/no-useless-rename`                                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/no-useless-return`                                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 5        |
| `eslint/no-var`                                              | P5                                        | The incumbent enables this family on TS only; do not broaden it to JS.                                                    | 0        |
| `eslint/no-void`                                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 115      |
| `eslint/no-with`                                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/object-shorthand`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 50       |
| `eslint/one-var`                                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 43       |
| `eslint/operator-assignment`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/prefer-arrow-callback`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 21       |
| `eslint/prefer-const`                                        | P5                                        | The incumbent enables this family on TS only; do not broaden it to JS.                                                    | 0        |
| `eslint/prefer-exponentiation-operator`                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/prefer-numeric-literals`                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/prefer-object-has-own`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 11       |
| `eslint/prefer-object-spread`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `eslint/prefer-promise-reject-errors`                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/prefer-regex-literals`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `eslint/prefer-rest-params`                                  | P5                                        | The incumbent enables this family on TS only; do not broaden it to JS.                                                    | 0        |
| `eslint/prefer-spread`                                       | P5                                        | The incumbent enables this family on TS only; do not broaden it to JS.                                                    | 0        |
| `eslint/prefer-template`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 362      |
| `eslint/preserve-caught-error`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 20       |
| `eslint/radix`                                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 12       |
| `eslint/require-yield`                                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/sort-vars`                                           | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 25       |
| `eslint/symbol-description`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/unicode-bom`                                         | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 5        |
| `eslint/use-isnan`                                           | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/valid-typeof`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/vars-on-top`                                         | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `eslint/yoda`                                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `import/consistent-type-specifier-style`                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 990      |
| `import/default`                                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `import/first`                                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 294      |
| `import/namespace`                                           | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 9        |
| `import/newline-after-import`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 105      |
| `import/no-absolute-path`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `import/no-amd`                                              | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `import/no-cycle`                                            | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 2        |
| `import/no-duplicates`                                       | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 2        |
| `import/no-empty-named-blocks`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 3        |
| `import/no-mutable-exports`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `import/no-named-as-default`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 47       |
| `import/no-named-as-default-member`                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 53       |
| `import/no-named-default`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `import/no-self-import`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `import/no-webpack-loader-syntax`                            | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `jsdoc/check-access`                                         | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `jsdoc/check-property-names`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `jsdoc/check-tag-names`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 251      |
| `jsdoc/empty-tags`                                           | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `jsdoc/implements-on-classes`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `jsdoc/no-blank-blocks`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `jsdoc/no-defaults`                                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `jsdoc/require-param-description`                            | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 14       |
| `jsdoc/require-param-name`                                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `jsdoc/require-property`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `jsdoc/require-property-description`                         | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `jsdoc/require-property-name`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `jsdoc/require-property-type`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `jsdoc/require-returns-description`                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 3        |
| `jsdoc/require-throws-description`                           | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `jsdoc/require-throws-type`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `jsdoc/require-yields`                                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 2        |
| `jsdoc/require-yields-description`                           | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `jsdoc/require-yields-type`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `jsx-a11y/alt-text`                                          | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 1        |
| `jsx-a11y/anchor-ambiguous-text`                             | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/anchor-has-content`                                | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 19       |
| `jsx-a11y/anchor-is-valid`                                   | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/aria-activedescendant-has-tabindex`                | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/aria-props`                                        | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/aria-proptypes`                                    | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/aria-role`                                         | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/aria-unsupported-elements`                         | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/autocomplete-valid`                                | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/click-events-have-key-events`                      | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 4        |
| `jsx-a11y/control-has-associated-label`                      | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 21       |
| `jsx-a11y/heading-has-content`                               | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 2        |
| `jsx-a11y/html-has-lang`                                     | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/iframe-has-title`                                  | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/img-redundant-alt`                                 | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/interactive-supports-focus`                        | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/label-has-associated-control`                      | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 17       |
| `jsx-a11y/lang`                                              | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/media-has-caption`                                 | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 1        |
| `jsx-a11y/mouse-events-have-key-events`                      | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/no-access-key`                                     | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/no-aria-hidden-on-focusable`                       | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/no-distracting-elements`                           | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/no-interactive-element-to-noninteractive-role`     | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/no-noninteractive-element-interactions`            | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 5        |
| `jsx-a11y/no-noninteractive-element-to-interactive-role`     | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/no-noninteractive-tabindex`                        | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 7        |
| `jsx-a11y/no-redundant-roles`                                | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 1        |
| `jsx-a11y/no-static-element-interactions`                    | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 3        |
| `jsx-a11y/role-has-required-aria-props`                      | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 1        |
| `jsx-a11y/role-supports-aria-props`                          | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/scope`                                             | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `jsx-a11y/tabindex-no-positive`                              | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `nextjs/google-font-display`                                 | Four apps                                 | Next app semantics apply in the four app roots, not in a generic package, CLI or standalone test.                         | 0        |
| `nextjs/google-font-preconnect`                              | Four apps                                 | Next app semantics apply in the four app roots, not in a generic package, CLI or standalone test.                         | 0        |
| `nextjs/inline-script-id`                                    | P1                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `nextjs/next-script-for-ga`                                  | Four apps                                 | Next app semantics apply in the four app roots, not in a generic package, CLI or standalone test.                         | 0        |
| `nextjs/no-assign-module-variable`                           | P1                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `nextjs/no-async-client-component`                           | Four apps                                 | Next app semantics apply in the four app roots, not in a generic package, CLI or standalone test.                         | 0        |
| `nextjs/no-before-interactive-script-outside-document`       | Four apps                                 | Next app semantics apply in the four app roots, not in a generic package, CLI or standalone test.                         | 0        |
| `nextjs/no-css-tags`                                         | Four apps                                 | Next app semantics apply in the four app roots, not in a generic package, CLI or standalone test.                         | 0        |
| `nextjs/no-document-import-in-page`                          | P1                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `nextjs/no-duplicate-head`                                   | P1                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `nextjs/no-head-element`                                     | Four apps                                 | Next app semantics apply in the four app roots, not in a generic package, CLI or standalone test.                         | 0        |
| `nextjs/no-head-import-in-document`                          | P1                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `nextjs/no-html-link-for-pages`                              | P1                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `nextjs/no-img-element`                                      | Four apps                                 | Next app semantics apply in the four app roots, not in a generic package, CLI or standalone test.                         | 0        |
| `nextjs/no-page-custom-font`                                 | Four apps                                 | Next app semantics apply in the four app roots, not in a generic package, CLI or standalone test.                         | 0        |
| `nextjs/no-script-component-in-head`                         | P1                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `nextjs/no-styled-jsx-in-document`                           | Four apps                                 | Next app semantics apply in the four app roots, not in a generic package, CLI or standalone test.                         | 0        |
| `nextjs/no-sync-scripts`                                     | P1                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `nextjs/no-title-in-document-head`                           | Four apps                                 | Next app semantics apply in the four app roots, not in a generic package, CLI or standalone test.                         | 0        |
| `nextjs/no-typos`                                            | Four apps                                 | Next app semantics apply in the four app roots, not in a generic package, CLI or standalone test.                         | 0        |
| `nextjs/no-unwanted-polyfillio`                              | Four apps                                 | Next app semantics apply in the four app roots, not in a generic package, CLI or standalone test.                         | 0        |
| `node/callback-return`                                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 14       |
| `node/exports-style`                                         | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `node/global-require`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `node/handle-callback-err`                                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `node/no-exports-assign`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `node/no-mixed-requires`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `node/no-new-require`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `node/no-path-concat`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/approx-constant`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/bad-array-method-on-arguments`                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/bad-bitwise-operator`                                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/bad-char-at-comparison`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/bad-comparison-sequence`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/bad-match-all-arg`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/bad-min-max-func`                                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/bad-object-literal-comparison`                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/bad-replace-all-arg`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/branches-sharing-code`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 5        |
| `oxc/const-comparisons`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/double-comparisons`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/erasing-op`                                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/misrefactored-assign-op`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/missing-throw`                                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/no-accumulating-spread`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 3        |
| `oxc/no-async-endpoint-handlers`                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/no-const-enum`                                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/no-this-in-exported-function`                           | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/number-arg-out-of-range`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/only-used-in-recursion`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `oxc/uninvoked-array-callback`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `playwright/consistent-spacing-between-blocks`               | Playwright e2e                            | Playwright defines which browser tests run and how its suites are declared.                                               | 9        |
| `playwright/expect-expect`                                   | Playwright e2e                            | Use the browser runner's assertion/retry semantics rather than Vitest matchers.                                           | 1        |
| `playwright/max-nested-describe`                             | Playwright e2e                            | Playwright defines which browser tests run and how its suites are declared.                                               | 0        |
| `playwright/missing-playwright-await`                        | Playwright e2e                            | Playwright actions and configured page locator methods require the intended async sequencing.                             | 33       |
| `playwright/no-conditional-expect`                           | Playwright e2e                            | Use the browser runner's assertion/retry semantics rather than Vitest matchers.                                           | 222      |
| `playwright/no-conditional-in-test`                          | Playwright e2e                            | Playwright defines which browser tests run and how its suites are declared.                                               | 80       |
| `playwright/no-duplicate-hooks`                              | Playwright e2e                            | Playwright alone owns these hooks, annotations or step lifetimes.                                                         | 0        |
| `playwright/no-duplicate-slow`                               | Playwright e2e                            | Playwright alone owns these hooks, annotations or step lifetimes.                                                         | 0        |
| `playwright/no-element-handle`                               | Playwright e2e                            | Enforce Playwright browser, locator and page-context semantics; these APIs are absent in product scripts.                 | 0        |
| `playwright/no-eval`                                         | Playwright e2e                            | Enforce Playwright browser, locator and page-context semantics; these APIs are absent in product scripts.                 | 0        |
| `playwright/no-focused-test`                                 | Playwright e2e                            | Playwright defines which browser tests run and how its suites are declared.                                               | 0        |
| `playwright/no-force-option`                                 | Playwright e2e                            | Enforce Playwright browser, locator and page-context semantics; these APIs are absent in product scripts.                 | 0        |
| `playwright/no-identical-title`                              | Playwright e2e                            | Playwright defines which browser tests run and how its suites are declared.                                               | 0        |
| `playwright/no-nested-step`                                  | Playwright e2e                            | Playwright alone owns these hooks, annotations or step lifetimes.                                                         | 0        |
| `playwright/no-networkidle`                                  | Playwright e2e                            | Enforce Playwright browser, locator and page-context semantics; these APIs are absent in product scripts.                 | 11       |
| `playwright/no-page-pause`                                   | Playwright e2e                            | Enforce Playwright browser, locator and page-context semantics; these APIs are absent in product scripts.                 | 0        |
| `playwright/no-skipped-test`                                 | Playwright e2e                            | Flag unconditional browser-test skips; runtime-conditional skips remain permitted.                                        | 0        |
| `playwright/no-standalone-expect`                            | Playwright e2e                            | Use the browser runner's assertion/retry semantics rather than Vitest matchers.                                           | 0        |
| `playwright/no-unnecessary-assertions`                       | Playwright e2e                            | Use the browser runner's assertion/retry semantics rather than Vitest matchers.                                           | 0        |
| `playwright/no-unsafe-references`                            | Playwright e2e                            | Enforce Playwright browser, locator and page-context semantics; these APIs are absent in product scripts.                 | 0        |
| `playwright/no-unused-locators`                              | Playwright e2e                            | Enforce Playwright browser, locator and page-context semantics; these APIs are absent in product scripts.                 | 0        |
| `playwright/no-useless-await`                                | Playwright e2e                            | Playwright defines which browser tests run and how its suites are declared.                                               | 0        |
| `playwright/no-useless-not`                                  | Playwright e2e                            | Use the browser runner's assertion/retry semantics rather than Vitest matchers.                                           | 6        |
| `playwright/no-wait-for-navigation`                          | Playwright e2e                            | Enforce Playwright browser, locator and page-context semantics; these APIs are absent in product scripts.                 | 0        |
| `playwright/no-wait-for-selector`                            | Playwright e2e                            | Enforce Playwright browser, locator and page-context semantics; these APIs are absent in product scripts.                 | 3        |
| `playwright/no-wait-for-timeout`                             | Playwright e2e                            | Enforce Playwright browser, locator and page-context semantics; these APIs are absent in product scripts.                 | 0        |
| `playwright/prefer-hooks-in-order`                           | Playwright e2e                            | Playwright alone owns these hooks, annotations or step lifetimes.                                                         | 1        |
| `playwright/prefer-hooks-on-top`                             | Playwright e2e                            | Playwright alone owns these hooks, annotations or step lifetimes.                                                         | 0        |
| `playwright/prefer-locator`                                  | Playwright e2e                            | Enforce Playwright browser, locator and page-context semantics; these APIs are absent in product scripts.                 | 4        |
| `playwright/prefer-to-have-count`                            | Playwright e2e                            | Use the browser runner's assertion/retry semantics rather than Vitest matchers.                                           | 3        |
| `playwright/prefer-to-have-length`                           | Playwright e2e                            | Use the browser runner's assertion/retry semantics rather than Vitest matchers.                                           | 1        |
| `playwright/prefer-web-first-assertions`                     | Playwright e2e                            | Enforce Playwright browser, locator and page-context semantics; these APIs are absent in product scripts.                 | 3        |
| `playwright/valid-describe-callback`                         | Playwright e2e                            | Playwright defines which browser tests run and how its suites are declared.                                               | 1        |
| `playwright/valid-expect`                                    | Playwright e2e                            | Use the browser runner's assertion/retry semantics rather than Vitest matchers.                                           | 4        |
| `playwright/valid-expect-in-promise`                         | Playwright e2e                            | Use the browser runner's assertion/retry semantics rather than Vitest matchers.                                           | 0        |
| `playwright/valid-test-tags`                                 | Playwright e2e                            | Playwright defines which browser tests run and how its suites are declared.                                               | 0        |
| `playwright/valid-title`                                     | Playwright e2e                            | Playwright defines which browser tests run and how its suites are declared.                                               | 0        |
| `promise/always-return`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 17       |
| `promise/catch-or-return`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 6        |
| `promise/no-callback-in-promise`                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `promise/no-multiple-resolved`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `promise/no-nesting`                                         | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `promise/no-new-statics`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `promise/no-promise-in-callback`                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `promise/no-return-wrap`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `promise/param-names`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 45       |
| `promise/prefer-await-to-callbacks`                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 93       |
| `promise/prefer-catch`                                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 45       |
| `promise/spec-only`                                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `promise/valid-params`                                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `query/exhaustive-deps`                                      | TS / Query                                | Query keys must describe their data dependencies.                                                                         | 5        |
| `query/infinite-query-property-order`                        | TS / Query                                | Preserve inference of page-related infinite-query options.                                                                | 0        |
| `query/mutation-property-order`                              | TS / Query                                | Preserve inference of related mutation options.                                                                           | 0        |
| `query/no-unstable-deps`                                     | TS / Query                                | A query result object is unstable as a hook dependency.                                                                   | 3        |
| `query/stable-query-client`                                  | TS / Query                                | Keep the QueryClient instance stable across renders.                                                                      | 0        |
| `react/button-has-type`                                      | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 29       |
| `react/capitalized-calls`                                    | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 0        |
| `react/checked-requires-onchange-or-readonly`                | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `react/display-name`                                         | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/error-boundaries`                                     | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/exhaustive-deps`                                      | P7                                        | Preserve root staging reach and the nine upstream hook-list exceptions.                                                   | 1        |
| `react/exhaustive-effect-dependencies`                       | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 19       |
| `react/forbid-dom-props`                                     | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `react/forbid-elements`                                      | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `react/globals`                                              | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/hook-use-state`                                       | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 20       |
| `react/hooks`                                                | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 0        |
| `react/iframe-missing-sandbox`                               | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 1        |
| `react/immutability`                                         | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/incompatible-library`                                 | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 1        |
| `react/invariant`                                            | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 0        |
| `react/jsx-curly-brace-presence`                             | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 1        |
| `react/jsx-fragments`                                        | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `react/jsx-key`                                              | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/jsx-no-comment-textnodes`                             | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/jsx-no-constructed-context-values`                    | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 8        |
| `react/jsx-no-duplicate-props`                               | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/jsx-no-script-url`                                    | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `react/jsx-no-target-blank`                                  | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `react/jsx-no-undef`                                         | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/jsx-no-useless-fragment`                              | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 41       |
| `react/jsx-pascal-case`                                      | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `react/jsx-props-no-spread-multi`                            | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `react/memo-dependencies`                                    | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 3        |
| `react/no-children-prop`                                     | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/no-clone-element`                                     | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 3        |
| `react/no-danger`                                            | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 3        |
| `react/no-danger-with-children`                              | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/no-deriving-state-in-effects`                         | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 0        |
| `react/no-did-mount-set-state`                               | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 0        |
| `react/no-did-update-set-state`                              | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 0        |
| `react/no-direct-mutation-state`                             | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/no-find-dom-node`                                     | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/no-is-mounted`                                        | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/no-namespace`                                         | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 0        |
| `react/no-object-type-as-default-prop`                       | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 20       |
| `react/no-react-children`                                    | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 3        |
| `react/no-redundant-should-component-update`                 | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 0        |
| `react/no-render-return-value`                               | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/no-set-state`                                         | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 0        |
| `react/no-string-refs`                                       | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/no-this-in-sfc`                                       | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 0        |
| `react/no-unescaped-entities`                                | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/no-unsafe`                                            | Framework TS + four apps (F1)             | TS React lifecycles; also check aliases in the four app source families. Partial legacy coverage only.                    | 0        |
| `react/no-unstable-nested-components`                        | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 34       |
| `react/no-will-update-set-state`                             | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 0        |
| `react/prefer-es6-class`                                     | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 0        |
| `react/prefer-function-component`                            | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 0        |
| `react/preserve-manual-memoization`                          | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/purity`                                               | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 9        |
| `react/refs`                                                 | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 1        |
| `react/require-render-return`                                | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/rule-suppression`                                     | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 1        |
| `react/rules-of-hooks`                                       | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/self-closing-comp`                                    | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `react/set-state-in-effect`                                  | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/set-state-in-render`                                  | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/state-in-constructor`                                 | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 2        |
| `react/static-components`                                    | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/style-prop-object`                                    | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `react/syntax`                                               | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 0        |
| `react/unsupported-syntax`                                   | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 0        |
| `react/use-memo`                                             | P6                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `react/void-dom-elements-no-children`                        | Framework JSX                             | Checks JSX/markup; apply where Core authors components and their rendered tests, not unrelated CLI sources.               | 0        |
| `react/void-use-memo`                                        | Framework TS                              | Checks React/hook semantics without requiring JSX; typed component code and tests can exercise it.                        | 0        |
| `typescript/adjacent-overload-signatures`                    | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/array-type`                                      | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 475      |
| `typescript/await-thenable`                                  | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 3        |
| `typescript/ban-ts-comment`                                  | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `typescript/ban-tslint-comment`                              | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `typescript/ban-types`                                       | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/class-literal-property-style`                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `typescript/consistent-generic-constructors`                 | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/consistent-return`                               | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 87       |
| `typescript/consistent-type-assertions`                      | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/consistent-type-exports`                         | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 9        |
| `typescript/consistent-type-imports`                         | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 111      |
| `typescript/dot-notation`                                    | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 9        |
| `typescript/method-signature-style`                          | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 187      |
| `typescript/no-array-delete`                                 | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/no-base-to-string`                               | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 230      |
| `typescript/no-confusing-non-null-assertion`                 | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/no-confusing-void-expression`                    | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 19       |
| `typescript/no-deprecated`                                   | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 319      |
| `typescript/no-duplicate-enum-values`                        | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `typescript/no-duplicate-type-constituents`                  | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 2        |
| `typescript/no-dynamic-delete`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 37       |
| `typescript/no-empty-interface`                              | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/no-empty-object-type`                            | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `typescript/no-explicit-any`                                 | P3                                        | The incumbent enables this family on JS only; do not broaden it to TS.                                                    | 0        |
| `typescript/no-extra-non-null-assertion`                     | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `typescript/no-extraneous-class`                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `typescript/no-floating-promises`                            | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 184      |
| `typescript/no-for-in-array`                                 | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/no-generated-empty-object-type`                  | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 3        |
| `typescript/no-implied-eval`                                 | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 3        |
| `typescript/no-import-type-side-effects`                     | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 46       |
| `typescript/no-inferrable-types`                             | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 7        |
| `typescript/no-invalid-void-type`                            | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 18       |
| `typescript/no-meaningless-void-operator`                    | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/no-misused-new`                                  | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `typescript/no-misused-promises`                             | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 70       |
| `typescript/no-misused-spread`                               | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 15       |
| `typescript/no-mixed-enums`                                  | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/no-namespace`                                    | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `typescript/no-non-null-asserted-nullish-coalescing`         | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/no-non-null-asserted-optional-chain`             | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `typescript/no-non-null-assertion`                           | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 2,587    |
| `typescript/no-redundant-type-constituents`                  | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 27       |
| `typescript/no-require-imports`                              | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `typescript/no-restricted-types`                             | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/no-this-alias`                                   | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `typescript/no-unnecessary-boolean-literal-compare`          | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 41       |
| `typescript/no-unnecessary-parameter-property-assignment`    | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/no-unnecessary-qualifier`                        | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/no-unnecessary-template-expression`              | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 1        |
| `typescript/no-unnecessary-type-arguments`                   | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 34       |
| `typescript/no-unnecessary-type-assertion`                   | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 562      |
| `typescript/no-unnecessary-type-constraint`                  | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `typescript/no-unnecessary-type-conversion`                  | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 90       |
| `typescript/no-unnecessary-type-parameters`                  | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 15       |
| `typescript/no-unsafe-argument`                              | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 357      |
| `typescript/no-unsafe-assignment`                            | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 2,099    |
| `typescript/no-unsafe-call`                                  | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 734      |
| `typescript/no-unsafe-declaration-merging`                   | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `typescript/no-unsafe-enum-assignment`                       | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/no-unsafe-enum-comparison`                       | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 4        |
| `typescript/no-unsafe-function-type`                         | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `typescript/no-unsafe-member-access`                         | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 2,374    |
| `typescript/no-unsafe-return`                                | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 447      |
| `typescript/no-unsafe-type-assertion`                        | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 2,937    |
| `typescript/no-unsafe-unary-minus`                           | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/no-useless-default-assignment`                   | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 1        |
| `typescript/no-useless-empty-export`                         | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `typescript/no-wrapper-object-types`                         | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `typescript/only-throw-error`                                | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 10       |
| `typescript/parameter-properties`                            | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 70       |
| `typescript/prefer-as-const`                                 | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `typescript/prefer-enum-initializers`                        | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/prefer-find`                                     | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 2        |
| `typescript/prefer-for-of`                                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `typescript/prefer-function-type`                            | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 1        |
| `typescript/prefer-includes`                                 | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 39       |
| `typescript/prefer-literal-enum-member`                      | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/prefer-namespace-keyword`                        | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `typescript/prefer-nullish-coalescing`                       | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 51       |
| `typescript/prefer-promise-reject-errors`                    | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 5        |
| `typescript/prefer-readonly`                                 | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 29       |
| `typescript/prefer-reduce-type-parameter`                    | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 1        |
| `typescript/prefer-regexp-exec`                              | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 87       |
| `typescript/prefer-return-this-type`                         | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/prefer-string-starts-ends-with`                  | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 11       |
| `typescript/prefer-ts-expect-error`                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `typescript/related-getter-setter-pairs`                     | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/require-array-sort-compare`                      | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 38       |
| `typescript/restrict-plus-operands`                          | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 3        |
| `typescript/restrict-template-expressions`                   | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 40       |
| `typescript/return-await`                                    | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 420      |
| `typescript/strict-boolean-expressions`                      | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 726      |
| `typescript/strict-void-return`                              | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 1,058    |
| `typescript/switch-exhaustiveness-check`                     | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 50       |
| `typescript/triple-slash-reference`                          | P2                                        | Preserve incumbent error severity and exact PL-0 path union; no profile widening.                                         | 0        |
| `typescript/unbound-method`                                  | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 134      |
| `typescript/unified-signatures`                              | TS, all profiles                          | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 0        |
| `typescript/use-unknown-in-catch-callback-variable`          | TS, all profiles; program only            | Typed/TypeScript-source check; keep it in eligible tests and scripts, not raw JavaScript.                                 | 20       |
| `unicorn/catch-error-name`                                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 80       |
| `unicorn/consistent-assert`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 12       |
| `unicorn/consistent-date-clone`                              | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `unicorn/consistent-empty-array-spread`                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/consistent-existence-index-check`                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 54       |
| `unicorn/consistent-template-literal-escape`                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/custom-error-definition`                            | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 31       |
| `unicorn/empty-brace-spaces`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/error-message`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 7        |
| `unicorn/escape-case`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 58       |
| `unicorn/explicit-timer-delay`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 4        |
| `unicorn/import-style`                                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 63       |
| `unicorn/new-for-builtins`                                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 10       |
| `unicorn/no-abusive-eslint-disable`                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-accessor-recursion`                              | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-anonymous-default-export`                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-array-fill-with-reference-type`                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `unicorn/no-array-method-this-argument`                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-array-reduce`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 28       |
| `unicorn/no-await-in-promise-methods`                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-confusing-array-with`                            | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-console-spaces`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-document-cookie`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `unicorn/no-empty-file`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-hex-escape`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 17       |
| `unicorn/no-instanceof-array`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-instanceof-builtins`                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-invalid-fetch-options`                           | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-invalid-remove-event-listener`                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-length-as-slice-end`                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-lonely-if`                                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 11       |
| `unicorn/no-magic-array-flat-depth`                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-negated-condition`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 149      |
| `unicorn/no-negation-in-equality-check`                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-new-array`                                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 4        |
| `unicorn/no-new-buffer`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-object-as-default-parameter`                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 16       |
| `unicorn/no-single-promise-in-promise-methods`               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-static-only-class`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-thenable`                                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 73       |
| `unicorn/no-this-assignment`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-typeof-undefined`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 2        |
| `unicorn/no-unnecessary-array-flat-depth`                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-unnecessary-array-splice-count`                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-unnecessary-await`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-unnecessary-slice-end`                           | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-unreadable-array-destructuring`                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 4        |
| `unicorn/no-unreadable-iife`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-useless-collection-argument`                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 9        |
| `unicorn/no-useless-error-capture-stack-trace`               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-useless-fallback-in-spread`                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 26       |
| `unicorn/no-useless-length-check`                            | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/no-useless-promise-resolve-reject`                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 2        |
| `unicorn/no-useless-spread`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 52       |
| `unicorn/no-useless-switch-case`                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 9        |
| `unicorn/no-useless-undefined`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 219      |
| `unicorn/no-zero-fractions`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 27       |
| `unicorn/numeric-separators-style`                           | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 751      |
| `unicorn/prefer-add-event-listener`                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 4        |
| `unicorn/prefer-array-find`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 7        |
| `unicorn/prefer-array-flat`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/prefer-array-flat-map`                              | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 2        |
| `unicorn/prefer-array-index-of`                              | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 3        |
| `unicorn/prefer-array-some`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/prefer-at`                                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 21       |
| `unicorn/prefer-bigint-literals`                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/prefer-blob-reading-methods`                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/prefer-class-fields`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/prefer-classlist-toggle`                            | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/prefer-code-point`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 30       |
| `unicorn/prefer-date-now`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `unicorn/prefer-default-parameters`                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `unicorn/prefer-dom-node-append`                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 15       |
| `unicorn/prefer-dom-node-remove`                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 4        |
| `unicorn/prefer-dom-node-text-content`                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 4        |
| `unicorn/prefer-event-target`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 8        |
| `unicorn/prefer-import-meta-properties`                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 114      |
| `unicorn/prefer-includes`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 2        |
| `unicorn/prefer-keyboard-event-key`                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/prefer-logical-operator-over-ternary`               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 10       |
| `unicorn/prefer-math-min-max`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/prefer-math-trunc`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/prefer-modern-dom-apis`                             | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/prefer-modern-math-apis`                            | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/prefer-module`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 34       |
| `unicorn/prefer-native-coercion-functions`                   | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 4        |
| `unicorn/prefer-negative-index`                              | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/prefer-node-protocol`                               | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 7        |
| `unicorn/prefer-number-properties`                           | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 49       |
| `unicorn/prefer-object-from-entries`                         | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/prefer-optional-catch-binding`                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 4        |
| `unicorn/prefer-prototype-methods`                           | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/prefer-query-selector`                              | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 122      |
| `unicorn/prefer-regexp-test`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 2        |
| `unicorn/prefer-response-static-json`                        | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 134      |
| `unicorn/prefer-set-has`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 28       |
| `unicorn/prefer-set-size`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/prefer-single-call`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 43       |
| `unicorn/prefer-spread`                                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 112      |
| `unicorn/prefer-string-replace-all`                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 430      |
| `unicorn/prefer-string-slice`                                | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1        |
| `unicorn/prefer-string-starts-ends-with`                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 11       |
| `unicorn/prefer-string-trim-start-end`                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/prefer-structured-clone`                            | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 14       |
| `unicorn/prefer-ternary`                                     | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 27       |
| `unicorn/prefer-type-error`                                  | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 41       |
| `unicorn/relative-url-style`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 7        |
| `unicorn/require-array-join-separator`                       | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 16       |
| `unicorn/require-module-attributes`                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/require-module-specifiers`                          | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 6        |
| `unicorn/require-number-to-fixed-digits-argument`            | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/require-post-message-target-origin`                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/switch-case-braces`                                 | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 935      |
| `unicorn/switch-case-break-position`                         | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `unicorn/text-encoding-identifier-case`                      | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 1,922    |
| `unicorn/throw-new-error`                                    | JS/TS, all profiles                       | Shared preset or Core adaptation; the same check applies to product, tests and scripts.                                   | 0        |
| `vitest/consistent-each-for`                                 | Vitest (not e2e)                          | These calls change which Vitest cases execute.                                                                            | 0        |
| `vitest/consistent-test-filename`                            | Vitest (not e2e)                          | Vitest defines this test declaration/suite convention; product, CLI and Playwright do not.                                | 0        |
| `vitest/consistent-test-it`                                  | Vitest (not e2e)                          | Vitest defines this test declaration/suite convention; product, CLI and Playwright do not.                                | 1,028    |
| `vitest/consistent-vitest-vi`                                | Vitest (not e2e)                          | Vitest owns its mock, spy and hoisting semantics.                                                                         | 0        |
| `vitest/expect-expect`                                       | Vitest (not e2e)                          | Check Vitest assertions with Vitest matcher and async semantics.                                                          | 136      |
| `vitest/hoisted-apis-on-top`                                 | Vitest (not e2e)                          | Vitest owns its mock, spy and hoisting semantics.                                                                         | 0        |
| `vitest/max-nested-describe`                                 | Vitest (not e2e)                          | Vitest defines this test declaration/suite convention; product, CLI and Playwright do not.                                | 0        |
| `vitest/no-alias-methods`                                    | Vitest (not e2e)                          | Vitest defines this test declaration/suite convention; product, CLI and Playwright do not.                                | 19       |
| `vitest/no-commented-out-tests`                              | Vitest (not e2e)                          | These calls change which Vitest cases execute.                                                                            | 0        |
| `vitest/no-conditional-expect`                               | Vitest (not e2e)                          | Check Vitest assertions with Vitest matcher and async semantics.                                                          | 397      |
| `vitest/no-conditional-tests`                                | Vitest (not e2e)                          | These calls change which Vitest cases execute.                                                                            | 17       |
| `vitest/no-disabled-tests`                                   | Vitest (not e2e)                          | These calls change which Vitest cases execute.                                                                            | 7        |
| `vitest/no-duplicate-hooks`                                  | Vitest (not e2e)                          | Hook ordering/lifetime is defined by the Vitest suite.                                                                    | 4        |
| `vitest/no-focused-tests`                                    | Vitest (not e2e)                          | These calls change which Vitest cases execute.                                                                            | 0        |
| `vitest/no-identical-title`                                  | Vitest (not e2e)                          | Vitest defines this test declaration/suite convention; product, CLI and Playwright do not.                                | 0        |
| `vitest/no-import-node-test`                                 | Vitest (not e2e)                          | Vitest defines this test declaration/suite convention; product, CLI and Playwright do not.                                | 0        |
| `vitest/no-interpolation-in-snapshots`                       | Vitest (not e2e)                          | Snapshots are asserted and updated by the Vitest runner.                                                                  | 0        |
| `vitest/no-large-snapshots`                                  | Vitest (not e2e)                          | Snapshots are asserted and updated by the Vitest runner.                                                                  | 0        |
| `vitest/no-mocks-import`                                     | Vitest (not e2e)                          | Vitest owns its mock, spy and hoisting semantics.                                                                         | 0        |
| `vitest/no-restricted-matchers`                              | Vitest (not e2e)                          | Check Vitest assertions with Vitest matcher and async semantics.                                                          | 0        |
| `vitest/no-restricted-vi-methods`                            | Vitest (not e2e)                          | Vitest owns its mock, spy and hoisting semantics.                                                                         | 0        |
| `vitest/no-standalone-expect`                                | Vitest (not e2e)                          | Check Vitest assertions with Vitest matcher and async semantics.                                                          | 430      |
| `vitest/no-test-prefixes`                                    | Vitest (not e2e)                          | Vitest defines this test declaration/suite convention; product, CLI and Playwright do not.                                | 0        |
| `vitest/no-test-return-statement`                            | Vitest (not e2e)                          | Vitest defines this test declaration/suite convention; product, CLI and Playwright do not.                                | 0        |
| `vitest/no-unneeded-async-expect-function`                   | Vitest (not e2e)                          | Check Vitest assertions with Vitest matcher and async semantics.                                                          | 0        |
| `vitest/padding-around-after-all-blocks`                     | Vitest (not e2e)                          | Hook ordering/lifetime is defined by the Vitest suite.                                                                    | 52       |
| `vitest/padding-around-test-blocks`                          | Vitest (not e2e)                          | Vitest defines this test declaration/suite convention; product, CLI and Playwright do not.                                | 936      |
| `vitest/prefer-called-exactly-once-with`                     | Vitest (not e2e)                          | Vitest owns its mock, spy and hoisting semantics.                                                                         | 9        |
| `vitest/prefer-called-once`                                  | Vitest (not e2e)                          | Vitest owns its mock, spy and hoisting semantics.                                                                         | 351      |
| `vitest/prefer-called-with`                                  | Vitest (not e2e)                          | Vitest owns its mock, spy and hoisting semantics.                                                                         | 88       |
| `vitest/prefer-comparison-matcher`                           | Vitest (not e2e)                          | Check Vitest assertions with Vitest matcher and async semantics.                                                          | 7        |
| `vitest/prefer-each`                                         | Vitest (not e2e)                          | These calls change which Vitest cases execute.                                                                            | 71       |
| `vitest/prefer-equality-matcher`                             | Vitest (not e2e)                          | Check Vitest assertions with Vitest matcher and async semantics.                                                          | 7        |
| `vitest/prefer-expect-resolves`                              | Vitest (not e2e)                          | Check Vitest assertions with Vitest matcher and async semantics.                                                          | 1,166    |
| `vitest/prefer-expect-type-of`                               | Vitest (not e2e)                          | Check Vitest assertions with Vitest matcher and async semantics.                                                          | 32       |
| `vitest/prefer-hooks-in-order`                               | Vitest (not e2e)                          | Hook ordering/lifetime is defined by the Vitest suite.                                                                    | 23       |
| `vitest/prefer-hooks-on-top`                                 | Vitest (not e2e)                          | Hook ordering/lifetime is defined by the Vitest suite.                                                                    | 11       |
| `vitest/prefer-mock-promise-shorthand`                       | Vitest (not e2e)                          | Vitest owns its mock, spy and hoisting semantics.                                                                         | 4        |
| `vitest/prefer-mock-return-shorthand`                        | Vitest (not e2e)                          | Vitest owns its mock, spy and hoisting semantics.                                                                         | 75       |
| `vitest/prefer-snapshot-hint`                                | Vitest (not e2e)                          | Snapshots are asserted and updated by the Vitest runner.                                                                  | 0        |
| `vitest/prefer-spy-on`                                       | Vitest (not e2e)                          | Vitest owns its mock, spy and hoisting semantics.                                                                         | 106      |
| `vitest/prefer-to-be`                                        | Vitest (not e2e)                          | Check Vitest assertions with Vitest matcher and async semantics.                                                          | 35       |
| `vitest/prefer-to-be-object`                                 | Vitest (not e2e)                          | Check Vitest assertions with Vitest matcher and async semantics.                                                          | 0        |
| `vitest/prefer-to-contain`                                   | Vitest (not e2e)                          | Check Vitest assertions with Vitest matcher and async semantics.                                                          | 3        |
| `vitest/prefer-to-have-been-called-times`                    | Vitest (not e2e)                          | Vitest owns its mock, spy and hoisting semantics.                                                                         | 8        |
| `vitest/prefer-to-have-length`                               | Vitest (not e2e)                          | Check Vitest assertions with Vitest matcher and async semantics.                                                          | 31       |
| `vitest/prefer-todo`                                         | Vitest (not e2e)                          | These calls change which Vitest cases execute.                                                                            | 7        |
| `vitest/require-awaited-expect-poll`                         | Vitest (not e2e)                          | Check Vitest assertions with Vitest matcher and async semantics.                                                          | 0        |
| `vitest/require-local-test-context-for-concurrent-snapshots` | Vitest (not e2e)                          | Snapshots are asserted and updated by the Vitest runner.                                                                  | 0        |
| `vitest/require-to-throw-message`                            | Vitest (not e2e)                          | Check Vitest assertions with Vitest matcher and async semantics.                                                          | 130      |
| `vitest/valid-describe-callback`                             | Vitest (not e2e)                          | Vitest defines this test declaration/suite convention; product, CLI and Playwright do not.                                | 1        |
| `vitest/valid-expect`                                        | Vitest (not e2e)                          | Check Vitest assertions with Vitest matcher and async semantics.                                                          | 944      |
| `vitest/valid-expect-in-promise`                             | Vitest (not e2e)                          | Check Vitest assertions with Vitest matcher and async semantics.                                                          | 0        |
| `vitest/warn-todo`                                           | Vitest (not e2e)                          | These calls change which Vitest cases execute.                                                                            | 4        |

### Pending entries

The 833 rows below mirror the staged JSON, with observed profile subtotals joined from the audit. “All eligible workspaces” disables the rule only where it was active in its underlying policy; it is not a permanent profile choice. 36 distinct repair task IDs; 93,870 findings before pending.

| Rule                                                  | Workspace scope         | Repair task                | Product | Tests  | Scripts/other | Count  |
| ----------------------------------------------------- | ----------------------- | -------------------------- | ------- | ------ | ------------- | ------ |
| `anti-slop/no-array-filter-map`                       | All eligible workspaces | `RS-anti-slop`             | 40      | 38     | 4             | 82     |
| `anti-slop/no-chained-type-assertions`                | `apps/admin`            | `RS-apps-admin`            | 5       | 0      | 0             | 5      |
| `anti-slop/no-chained-type-assertions`                | `apps/factory-console`  | `RS-apps-factory-console`  | 0       | 1      | 0             | 1      |
| `anti-slop/no-chained-type-assertions`                | `packages/api`          | `RS-packages-api`          | 50      | 19     | 0             | 69     |
| `anti-slop/no-chained-type-assertions`                | `packages/auth`         | `RS-packages-auth`         | 1       | 0      | 0             | 1      |
| `anti-slop/no-chained-type-assertions`                | `packages/database`     | `RS-packages-database`     | 1       | 0      | 0             | 1      |
| `anti-slop/no-chained-type-assertions`                | `packages/ui`           | `RS-packages-ui`           | 28      | 0      | 0             | 28     |
| `anti-slop/no-chained-type-assertions`                | `tests`                 | `RS-tests`                 | 0       | 219    | 0             | 219    |
| `anti-slop/no-conditional-empty-object-spread`        | `(root)`                | `RS-root`                  | 0       | 0      | 5             | 5      |
| `anti-slop/no-conditional-empty-object-spread`        | `apps/admin`            | `RS-apps-admin`            | 15      | 0      | 0             | 15     |
| `anti-slop/no-conditional-empty-object-spread`        | `apps/donor`            | `RS-apps-donor`            | 1       | 0      | 0             | 1      |
| `anti-slop/no-conditional-empty-object-spread`        | `apps/factory-console`  | `RS-apps-factory-console`  | 11      | 3      | 0             | 14     |
| `anti-slop/no-conditional-empty-object-spread`        | `apps/missionary`       | `RS-apps-missionary`       | 2       | 0      | 0             | 2      |
| `anti-slop/no-conditional-empty-object-spread`        | `packages/api`          | `RS-packages-api`          | 31      | 1      | 0             | 32     |
| `anti-slop/no-conditional-empty-object-spread`        | `packages/auth`         | `RS-packages-auth`         | 4       | 0      | 0             | 4      |
| `anti-slop/no-conditional-empty-object-spread`        | `packages/database`     | `RS-packages-database`     | 2       | 0      | 0             | 2      |
| `anti-slop/no-conditional-empty-object-spread`        | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 1       | 0      | 0             | 1      |
| `anti-slop/no-conditional-empty-object-spread`        | `packages/graphql`      | `RS-packages-graphql`      | 1       | 0      | 0             | 1      |
| `anti-slop/no-conditional-empty-object-spread`        | `packages/ui`           | `RS-packages-ui`           | 10      | 0      | 0             | 10     |
| `anti-slop/no-conditional-empty-object-spread`        | `scripts`               | `RS-scripts`               | 0       | 0      | 27            | 27     |
| `anti-slop/no-conditional-empty-object-spread`        | `tests`                 | `RS-tests`                 | 0       | 37     | 0             | 37     |
| `anti-slop/no-conditional-empty-object-spread`        | `tooling/eslint-config` | `RS-tooling-eslint-config` | 0       | 0      | 2             | 2      |
| `anti-slop/no-known-value-widening`                   | `(root)`                | `RS-root`                  | 0       | 0      | 5             | 5      |
| `anti-slop/no-known-value-widening`                   | `apps/admin`            | `RS-apps-admin`            | 87      | 0      | 0             | 87     |
| `anti-slop/no-known-value-widening`                   | `apps/donor`            | `RS-apps-donor`            | 5       | 0      | 0             | 5      |
| `anti-slop/no-known-value-widening`                   | `apps/factory-console`  | `RS-apps-factory-console`  | 18      | 7      | 0             | 25     |
| `anti-slop/no-known-value-widening`                   | `apps/missionary`       | `RS-apps-missionary`       | 7       | 0      | 0             | 7      |
| `anti-slop/no-known-value-widening`                   | `packages/api`          | `RS-packages-api`          | 77      | 2      | 0             | 79     |
| `anti-slop/no-known-value-widening`                   | `packages/auth`         | `RS-packages-auth`         | 9       | 0      | 0             | 9      |
| `anti-slop/no-known-value-widening`                   | `packages/config`       | `RS-packages-config`       | 6       | 0      | 0             | 6      |
| `anti-slop/no-known-value-widening`                   | `packages/database`     | `RS-packages-database`     | 19      | 0      | 0             | 19     |
| `anti-slop/no-known-value-widening`                   | `packages/email`        | `RS-packages-email`        | 14      | 0      | 0             | 14     |
| `anti-slop/no-known-value-widening`                   | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 1       | 0      | 0             | 1      |
| `anti-slop/no-known-value-widening`                   | `packages/graphql`      | `RS-packages-graphql`      | 2       | 0      | 0             | 2      |
| `anti-slop/no-known-value-widening`                   | `packages/lib`          | `RS-packages-lib`          | 13      | 0      | 0             | 13     |
| `anti-slop/no-known-value-widening`                   | `packages/missionary`   | `RS-packages-missionary`   | 4       | 0      | 0             | 4      |
| `anti-slop/no-known-value-widening`                   | `packages/ui`           | `RS-packages-ui`           | 10      | 0      | 0             | 10     |
| `anti-slop/no-known-value-widening`                   | `scripts`               | `RS-scripts`               | 0       | 0      | 8             | 8      |
| `anti-slop/no-known-value-widening`                   | `tests`                 | `RS-tests`                 | 0       | 341    | 0             | 341    |
| `anti-slop/no-module-mocking`                         | `packages/api`          | `RS-packages-api`          | 0       | 26     | 0             | 26     |
| `anti-slop/no-module-mocking`                         | `packages/auth`         | `RS-packages-auth`         | 0       | 10     | 0             | 10     |
| `anti-slop/no-module-mocking`                         | `tests`                 | `RS-tests`                 | 0       | 1,265  | 0             | 1,265  |
| `anti-slop/no-object-parameters`                      | All eligible workspaces | `RS-anti-slop`             | 2       | 16     | 0             | 18     |
| `anti-slop/no-reflect-apply`                          | `tests`                 | `RS-tests`                 | 0       | 11     | 0             | 11     |
| `anti-slop/no-reflect-get`                            | `tests`                 | `RS-tests`                 | 0       | 17     | 0             | 17     |
| `anti-slop/no-runtime-typeof`                         | `(root)`                | `RS-root`                  | 0       | 0      | 6             | 6      |
| `anti-slop/no-runtime-typeof`                         | `apps/admin`            | `RS-apps-admin`            | 244     | 0      | 0             | 244    |
| `anti-slop/no-runtime-typeof`                         | `apps/donor`            | `RS-apps-donor`            | 24      | 0      | 0             | 24     |
| `anti-slop/no-runtime-typeof`                         | `apps/factory-console`  | `RS-apps-factory-console`  | 27      | 3      | 0             | 30     |
| `anti-slop/no-runtime-typeof`                         | `apps/missionary`       | `RS-apps-missionary`       | 8       | 0      | 0             | 8      |
| `anti-slop/no-runtime-typeof`                         | `packages/api`          | `RS-packages-api`          | 312     | 1      | 0             | 313    |
| `anti-slop/no-runtime-typeof`                         | `packages/auth`         | `RS-packages-auth`         | 23      | 0      | 0             | 23     |
| `anti-slop/no-runtime-typeof`                         | `packages/config`       | `RS-packages-config`       | 6       | 0      | 0             | 6      |
| `anti-slop/no-runtime-typeof`                         | `packages/database`     | `RS-packages-database`     | 23      | 0      | 0             | 23     |
| `anti-slop/no-runtime-typeof`                         | `packages/email`        | `RS-packages-email`        | 13      | 0      | 0             | 13     |
| `anti-slop/no-runtime-typeof`                         | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 54      | 0      | 0             | 54     |
| `anti-slop/no-runtime-typeof`                         | `packages/graphql`      | `RS-packages-graphql`      | 1       | 0      | 0             | 1      |
| `anti-slop/no-runtime-typeof`                         | `packages/lib`          | `RS-packages-lib`          | 26      | 0      | 0             | 26     |
| `anti-slop/no-runtime-typeof`                         | `packages/missionary`   | `RS-packages-missionary`   | 2       | 0      | 0             | 2      |
| `anti-slop/no-runtime-typeof`                         | `packages/ui`           | `RS-packages-ui`           | 84      | 0      | 0             | 84     |
| `anti-slop/no-runtime-typeof`                         | `scripts`               | `RS-scripts`               | 0       | 0      | 25            | 25     |
| `anti-slop/no-runtime-typeof`                         | `tests`                 | `RS-tests`                 | 0       | 327    | 0             | 327    |
| `anti-slop/no-runtime-typeof`                         | `tooling/quality`       | `RS-tooling-quality`       | 0       | 0      | 1             | 1      |
| `anti-slop/no-shape-in-symbol-names`                  | `apps/admin`            | `RS-apps-admin`            | 9       | 0      | 0             | 9      |
| `anti-slop/no-shape-in-symbol-names`                  | `packages/api`          | `RS-packages-api`          | 35      | 0      | 0             | 35     |
| `anti-slop/no-shape-in-symbol-names`                  | `packages/database`     | `RS-packages-database`     | 3       | 0      | 0             | 3      |
| `anti-slop/no-shape-in-symbol-names`                  | `packages/missionary`   | `RS-packages-missionary`   | 13      | 0      | 0             | 13     |
| `anti-slop/no-shape-in-symbol-names`                  | `scripts`               | `RS-scripts`               | 0       | 0      | 2             | 2      |
| `anti-slop/no-shape-in-symbol-names`                  | `tests`                 | `RS-tests`                 | 0       | 81     | 0             | 81     |
| `anti-slop/no-unknown-parameters`                     | `apps/admin`            | `RS-apps-admin`            | 75      | 0      | 0             | 75     |
| `anti-slop/no-unknown-parameters`                     | `apps/donor`            | `RS-apps-donor`            | 8       | 0      | 0             | 8      |
| `anti-slop/no-unknown-parameters`                     | `apps/factory-console`  | `RS-apps-factory-console`  | 12      | 0      | 0             | 12     |
| `anti-slop/no-unknown-parameters`                     | `apps/missionary`       | `RS-apps-missionary`       | 3       | 0      | 0             | 3      |
| `anti-slop/no-unknown-parameters`                     | `packages/api`          | `RS-packages-api`          | 188     | 0      | 0             | 188    |
| `anti-slop/no-unknown-parameters`                     | `packages/auth`         | `RS-packages-auth`         | 11      | 0      | 0             | 11     |
| `anti-slop/no-unknown-parameters`                     | `packages/config`       | `RS-packages-config`       | 6       | 0      | 0             | 6      |
| `anti-slop/no-unknown-parameters`                     | `packages/database`     | `RS-packages-database`     | 14      | 0      | 0             | 14     |
| `anti-slop/no-unknown-parameters`                     | `packages/email`        | `RS-packages-email`        | 18      | 0      | 0             | 18     |
| `anti-slop/no-unknown-parameters`                     | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 15      | 0      | 0             | 15     |
| `anti-slop/no-unknown-parameters`                     | `packages/graphql`      | `RS-packages-graphql`      | 23      | 0      | 0             | 23     |
| `anti-slop/no-unknown-parameters`                     | `packages/lib`          | `RS-packages-lib`          | 9       | 0      | 0             | 9      |
| `anti-slop/no-unknown-parameters`                     | `packages/missionary`   | `RS-packages-missionary`   | 4       | 0      | 0             | 4      |
| `anti-slop/no-unknown-parameters`                     | `packages/ui`           | `RS-packages-ui`           | 37      | 0      | 0             | 37     |
| `anti-slop/no-unknown-returns`                        | `apps/admin`            | `RS-apps-admin`            | 37      | 0      | 0             | 37     |
| `anti-slop/no-unknown-returns`                        | `apps/factory-console`  | `RS-apps-factory-console`  | 2       | 0      | 0             | 2      |
| `anti-slop/no-unknown-returns`                        | `apps/missionary`       | `RS-apps-missionary`       | 3       | 0      | 0             | 3      |
| `anti-slop/no-unknown-returns`                        | `packages/api`          | `RS-packages-api`          | 23      | 1      | 0             | 24     |
| `anti-slop/no-unknown-returns`                        | `packages/database`     | `RS-packages-database`     | 3       | 0      | 0             | 3      |
| `anti-slop/no-unknown-returns`                        | `packages/ui`           | `RS-packages-ui`           | 5       | 0      | 0             | 5      |
| `anti-slop/no-unknown-returns`                        | `scripts`               | `RS-scripts`               | 0       | 0      | 1             | 1      |
| `anti-slop/no-unknown-returns`                        | `tests`                 | `RS-tests`                 | 0       | 147    | 0             | 147    |
| `anti-slop/no-unsafe-dictionary-type`                 | `(root)`                | `RS-root`                  | 0       | 0      | 5             | 5      |
| `anti-slop/no-unsafe-dictionary-type`                 | `apps/admin`            | `RS-apps-admin`            | 85      | 0      | 0             | 85     |
| `anti-slop/no-unsafe-dictionary-type`                 | `apps/donor`            | `RS-apps-donor`            | 6       | 0      | 0             | 6      |
| `anti-slop/no-unsafe-dictionary-type`                 | `apps/factory-console`  | `RS-apps-factory-console`  | 12      | 56     | 0             | 68     |
| `anti-slop/no-unsafe-dictionary-type`                 | `apps/missionary`       | `RS-apps-missionary`       | 1       | 0      | 0             | 1      |
| `anti-slop/no-unsafe-dictionary-type`                 | `packages/api`          | `RS-packages-api`          | 212     | 17     | 0             | 229    |
| `anti-slop/no-unsafe-dictionary-type`                 | `packages/auth`         | `RS-packages-auth`         | 6       | 0      | 0             | 6      |
| `anti-slop/no-unsafe-dictionary-type`                 | `packages/database`     | `RS-packages-database`     | 48      | 0      | 0             | 48     |
| `anti-slop/no-unsafe-dictionary-type`                 | `packages/email`        | `RS-packages-email`        | 35      | 0      | 0             | 35     |
| `anti-slop/no-unsafe-dictionary-type`                 | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 7       | 0      | 0             | 7      |
| `anti-slop/no-unsafe-dictionary-type`                 | `packages/graphql`      | `RS-packages-graphql`      | 15      | 0      | 0             | 15     |
| `anti-slop/no-unsafe-dictionary-type`                 | `packages/lib`          | `RS-packages-lib`          | 12      | 0      | 0             | 12     |
| `anti-slop/no-unsafe-dictionary-type`                 | `packages/missionary`   | `RS-packages-missionary`   | 1       | 0      | 0             | 1      |
| `anti-slop/no-unsafe-dictionary-type`                 | `packages/mock-data`    | `RS-packages-mock-data`    | 1       | 0      | 0             | 1      |
| `anti-slop/no-unsafe-dictionary-type`                 | `packages/ui`           | `RS-packages-ui`           | 35      | 0      | 0             | 35     |
| `anti-slop/no-unsafe-dictionary-type`                 | `scripts`               | `RS-scripts`               | 0       | 0      | 11            | 11     |
| `anti-slop/no-unsafe-dictionary-type`                 | `tests`                 | `RS-tests`                 | 0       | 827    | 0             | 827    |
| `anti-slop/require-readable-spacing`                  | `(root)`                | `RS-root`                  | 0       | 0      | 80            | 80     |
| `anti-slop/require-readable-spacing`                  | `.oss-scanner`          | `RS-oss-scanner`           | 0       | 0      | 16            | 16     |
| `anti-slop/require-readable-spacing`                  | `apps/admin`            | `RS-apps-admin`            | 3,930   | 0      | 0             | 3,930  |
| `anti-slop/require-readable-spacing`                  | `apps/donor`            | `RS-apps-donor`            | 411     | 0      | 0             | 411    |
| `anti-slop/require-readable-spacing`                  | `apps/factory-console`  | `RS-apps-factory-console`  | 965     | 527    | 0             | 1,492  |
| `anti-slop/require-readable-spacing`                  | `apps/missionary`       | `RS-apps-missionary`       | 462     | 0      | 0             | 462    |
| `anti-slop/require-readable-spacing`                  | `packages/api`          | `RS-packages-api`          | 4,319   | 245    | 0             | 4,564  |
| `anti-slop/require-readable-spacing`                  | `packages/auth`         | `RS-packages-auth`         | 252     | 37     | 0             | 289    |
| `anti-slop/require-readable-spacing`                  | `packages/config`       | `RS-packages-config`       | 29      | 0      | 0             | 29     |
| `anti-slop/require-readable-spacing`                  | `packages/database`     | `RS-packages-database`     | 305     | 0      | 0             | 305    |
| `anti-slop/require-readable-spacing`                  | `packages/email`        | `RS-packages-email`        | 100     | 0      | 0             | 100    |
| `anti-slop/require-readable-spacing`                  | `packages/env`          | `RS-packages-env`          | 48      | 0      | 0             | 48     |
| `anti-slop/require-readable-spacing`                  | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 485     | 0      | 0             | 485    |
| `anti-slop/require-readable-spacing`                  | `packages/graphql`      | `RS-packages-graphql`      | 56      | 0      | 0             | 56     |
| `anti-slop/require-readable-spacing`                  | `packages/lib`          | `RS-packages-lib`          | 276     | 0      | 0             | 276    |
| `anti-slop/require-readable-spacing`                  | `packages/missionary`   | `RS-packages-missionary`   | 231     | 0      | 0             | 231    |
| `anti-slop/require-readable-spacing`                  | `packages/mock-data`    | `RS-packages-mock-data`    | 23      | 0      | 0             | 23     |
| `anti-slop/require-readable-spacing`                  | `packages/ui`           | `RS-packages-ui`           | 1,360   | 0      | 0             | 1,360  |
| `anti-slop/require-readable-spacing`                  | `scripts`               | `RS-scripts`               | 0       | 0      | 4,594         | 4,594  |
| `anti-slop/require-readable-spacing`                  | `tests`                 | `RS-tests`                 | 0       | 22,877 | 0             | 22,877 |
| `anti-slop/require-readable-spacing`                  | `tooling/eslint-config` | `RS-tooling-eslint-config` | 0       | 0      | 64            | 64     |
| `anti-slop/require-readable-spacing`                  | `tooling/quality`       | `RS-tooling-quality`       | 0       | 0      | 49            | 49     |
| `anti-slop/require-safety-comment-for-type-assertion` | `(root)`                | `RS-root`                  | 0       | 0      | 5             | 5      |
| `anti-slop/require-safety-comment-for-type-assertion` | `apps/admin`            | `RS-apps-admin`            | 270     | 0      | 0             | 270    |
| `anti-slop/require-safety-comment-for-type-assertion` | `apps/donor`            | `RS-apps-donor`            | 17      | 0      | 0             | 17     |
| `anti-slop/require-safety-comment-for-type-assertion` | `apps/factory-console`  | `RS-apps-factory-console`  | 36      | 56     | 0             | 92     |
| `anti-slop/require-safety-comment-for-type-assertion` | `apps/missionary`       | `RS-apps-missionary`       | 19      | 0      | 0             | 19     |
| `anti-slop/require-safety-comment-for-type-assertion` | `packages/api`          | `RS-packages-api`          | 518     | 87     | 0             | 605    |
| `anti-slop/require-safety-comment-for-type-assertion` | `packages/auth`         | `RS-packages-auth`         | 18      | 11     | 0             | 29     |
| `anti-slop/require-safety-comment-for-type-assertion` | `packages/config`       | `RS-packages-config`       | 13      | 0      | 0             | 13     |
| `anti-slop/require-safety-comment-for-type-assertion` | `packages/database`     | `RS-packages-database`     | 67      | 0      | 0             | 67     |
| `anti-slop/require-safety-comment-for-type-assertion` | `packages/email`        | `RS-packages-email`        | 5       | 0      | 0             | 5      |
| `anti-slop/require-safety-comment-for-type-assertion` | `packages/env`          | `RS-packages-env`          | 4       | 0      | 0             | 4      |
| `anti-slop/require-safety-comment-for-type-assertion` | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 10      | 0      | 0             | 10     |
| `anti-slop/require-safety-comment-for-type-assertion` | `packages/graphql`      | `RS-packages-graphql`      | 30      | 0      | 0             | 30     |
| `anti-slop/require-safety-comment-for-type-assertion` | `packages/lib`          | `RS-packages-lib`          | 18      | 0      | 0             | 18     |
| `anti-slop/require-safety-comment-for-type-assertion` | `packages/missionary`   | `RS-packages-missionary`   | 6       | 0      | 0             | 6      |
| `anti-slop/require-safety-comment-for-type-assertion` | `packages/mock-data`    | `RS-packages-mock-data`    | 4       | 0      | 0             | 4      |
| `anti-slop/require-safety-comment-for-type-assertion` | `packages/ui`           | `RS-packages-ui`           | 219     | 0      | 0             | 219    |
| `anti-slop/require-safety-comment-for-type-assertion` | `scripts`               | `RS-scripts`               | 0       | 0      | 9             | 9      |
| `anti-slop/require-safety-comment-for-type-assertion` | `tests`                 | `RS-tests`                 | 0       | 2,872  | 0             | 2,872  |
| `eslint/accessor-pairs`                               | `tests`                 | `RS-tests`                 | 0       | 2      | 0             | 2      |
| `eslint/arrow-body-style`                             | All eligible workspaces | `RS-javascript`            | 50      | 9      | 1             | 60     |
| `eslint/curly`                                        | `(root)`                | `RS-root`                  | 0       | 0      | 15            | 15     |
| `eslint/curly`                                        | `apps/admin`            | `RS-apps-admin`            | 794     | 0      | 0             | 794    |
| `eslint/curly`                                        | `apps/donor`            | `RS-apps-donor`            | 103     | 0      | 0             | 103    |
| `eslint/curly`                                        | `apps/factory-console`  | `RS-apps-factory-console`  | 415     | 118    | 0             | 533    |
| `eslint/curly`                                        | `apps/missionary`       | `RS-apps-missionary`       | 136     | 0      | 0             | 136    |
| `eslint/curly`                                        | `packages/api`          | `RS-packages-api`          | 607     | 5      | 0             | 612    |
| `eslint/curly`                                        | `packages/auth`         | `RS-packages-auth`         | 76      | 2      | 0             | 78     |
| `eslint/curly`                                        | `packages/database`     | `RS-packages-database`     | 22      | 0      | 0             | 22     |
| `eslint/curly`                                        | `packages/email`        | `RS-packages-email`        | 3       | 0      | 0             | 3      |
| `eslint/curly`                                        | `packages/env`          | `RS-packages-env`          | 26      | 0      | 0             | 26     |
| `eslint/curly`                                        | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 89      | 0      | 0             | 89     |
| `eslint/curly`                                        | `packages/graphql`      | `RS-packages-graphql`      | 31      | 0      | 0             | 31     |
| `eslint/curly`                                        | `packages/lib`          | `RS-packages-lib`          | 60      | 0      | 0             | 60     |
| `eslint/curly`                                        | `packages/missionary`   | `RS-packages-missionary`   | 50      | 0      | 0             | 50     |
| `eslint/curly`                                        | `packages/mock-data`    | `RS-packages-mock-data`    | 5       | 0      | 0             | 5      |
| `eslint/curly`                                        | `packages/ui`           | `RS-packages-ui`           | 344     | 0      | 0             | 344    |
| `eslint/curly`                                        | `scripts`               | `RS-scripts`               | 0       | 0      | 1,385         | 1,385  |
| `eslint/curly`                                        | `tests`                 | `RS-tests`                 | 0       | 2,617  | 0             | 2,617  |
| `eslint/curly`                                        | `tooling/eslint-config` | `RS-tooling-eslint-config` | 0       | 0      | 10            | 10     |
| `eslint/curly`                                        | `tooling/quality`       | `RS-tooling-quality`       | 0       | 0      | 33            | 33     |
| `eslint/default-case`                                 | All eligible workspaces | `RS-javascript`            | 34      | 5      | 0             | 39     |
| `eslint/default-param-last`                           | `scripts`               | `RS-scripts`               | 0       | 0      | 2             | 2      |
| `eslint/eqeqeq`                                       | `packages/ui`           | `RS-packages-ui`           | 1       | 0      | 0             | 1      |
| `eslint/func-name-matching`                           | `apps/admin`            | `RS-apps-admin`            | 1       | 0      | 0             | 1      |
| `eslint/func-names`                                   | All eligible workspaces | `RS-javascript`            | 2       | 15     | 0             | 17     |
| `eslint/logical-assignment-operators`                 | `packages/api`          | `RS-packages-api`          | 1       | 0      | 0             | 1      |
| `eslint/max-classes-per-file`                         | All eligible workspaces | `RS-javascript`            | 3       | 12     | 1             | 16     |
| `eslint/no-alert`                                     | All eligible workspaces | `RS-javascript`            | 2       | 0      | 0             | 2      |
| `eslint/no-case-declarations`                         | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 1       | 0      | 0             | 1      |
| `eslint/no-constant-binary-expression`                | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `eslint/no-control-regex`                             | All eligible workspaces | `RS-javascript`            | 3       | 5      | 4             | 12     |
| `eslint/no-div-regex`                                 | All eligible workspaces | `RS-javascript`            | 5       | 4      | 1             | 10     |
| `eslint/no-dupe-keys`                                 | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `eslint/no-duplicate-imports`                         | All eligible workspaces | `RS-javascript`            | 2       | 3      | 0             | 5      |
| `eslint/no-else-return`                               | `packages/ui`           | `RS-packages-ui`           | 1       | 0      | 0             | 1      |
| `eslint/no-empty`                                     | All eligible workspaces | `RS-javascript`            | 8       | 0      | 4             | 12     |
| `eslint/no-empty-function`                            | All eligible workspaces | `RS-javascript`            | 25      | 42     | 22            | 89     |
| `eslint/no-empty-pattern`                             | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `eslint/no-eq-null`                                   | `apps/admin`            | `RS-apps-admin`            | 30      | 0      | 0             | 30     |
| `eslint/no-eq-null`                                   | `packages/api`          | `RS-packages-api`          | 42      | 2      | 0             | 44     |
| `eslint/no-eq-null`                                   | `packages/auth`         | `RS-packages-auth`         | 2       | 0      | 0             | 2      |
| `eslint/no-eq-null`                                   | `packages/email`        | `RS-packages-email`        | 2       | 0      | 0             | 2      |
| `eslint/no-eq-null`                                   | `packages/missionary`   | `RS-packages-missionary`   | 6       | 0      | 0             | 6      |
| `eslint/no-eq-null`                                   | `packages/ui`           | `RS-packages-ui`           | 17      | 0      | 0             | 17     |
| `eslint/no-eq-null`                                   | `scripts`               | `RS-scripts`               | 0       | 0      | 3             | 3      |
| `eslint/no-eq-null`                                   | `tests`                 | `RS-tests`                 | 0       | 9      | 0             | 9      |
| `eslint/no-inner-declarations`                        | All eligible workspaces | `RS-javascript`            | 0       | 2      | 5             | 7      |
| `eslint/no-loop-func`                                 | All eligible workspaces | `RS-javascript`            | 1       | 28     | 5             | 34     |
| `eslint/no-multi-assign`                              | All eligible workspaces | `RS-javascript`            | 1       | 13     | 0             | 14     |
| `eslint/no-negated-condition`                         | `apps/admin`            | `RS-apps-admin`            | 31      | 0      | 0             | 31     |
| `eslint/no-negated-condition`                         | `apps/donor`            | `RS-apps-donor`            | 7       | 0      | 0             | 7      |
| `eslint/no-negated-condition`                         | `apps/factory-console`  | `RS-apps-factory-console`  | 29      | 0      | 0             | 29     |
| `eslint/no-negated-condition`                         | `apps/missionary`       | `RS-apps-missionary`       | 7       | 0      | 0             | 7      |
| `eslint/no-negated-condition`                         | `packages/api`          | `RS-packages-api`          | 14      | 0      | 0             | 14     |
| `eslint/no-negated-condition`                         | `packages/auth`         | `RS-packages-auth`         | 2       | 0      | 0             | 2      |
| `eslint/no-negated-condition`                         | `packages/database`     | `RS-packages-database`     | 1       | 0      | 0             | 1      |
| `eslint/no-negated-condition`                         | `packages/email`        | `RS-packages-email`        | 1       | 0      | 0             | 1      |
| `eslint/no-negated-condition`                         | `packages/lib`          | `RS-packages-lib`          | 2       | 0      | 0             | 2      |
| `eslint/no-negated-condition`                         | `packages/missionary`   | `RS-packages-missionary`   | 1       | 0      | 0             | 1      |
| `eslint/no-negated-condition`                         | `packages/ui`           | `RS-packages-ui`           | 19      | 0      | 0             | 19     |
| `eslint/no-negated-condition`                         | `scripts`               | `RS-scripts`               | 0       | 0      | 20            | 20     |
| `eslint/no-negated-condition`                         | `tests`                 | `RS-tests`                 | 0       | 15     | 0             | 15     |
| `eslint/no-nested-ternary`                            | `(root)`                | `RS-root`                  | 0       | 0      | 2             | 2      |
| `eslint/no-nested-ternary`                            | `apps/admin`            | `RS-apps-admin`            | 140     | 0      | 0             | 140    |
| `eslint/no-nested-ternary`                            | `apps/donor`            | `RS-apps-donor`            | 28      | 0      | 0             | 28     |
| `eslint/no-nested-ternary`                            | `apps/factory-console`  | `RS-apps-factory-console`  | 63      | 4      | 0             | 67     |
| `eslint/no-nested-ternary`                            | `apps/missionary`       | `RS-apps-missionary`       | 29      | 0      | 0             | 29     |
| `eslint/no-nested-ternary`                            | `packages/api`          | `RS-packages-api`          | 19      | 0      | 0             | 19     |
| `eslint/no-nested-ternary`                            | `packages/auth`         | `RS-packages-auth`         | 2       | 0      | 0             | 2      |
| `eslint/no-nested-ternary`                            | `packages/database`     | `RS-packages-database`     | 1       | 0      | 0             | 1      |
| `eslint/no-nested-ternary`                            | `packages/email`        | `RS-packages-email`        | 1       | 0      | 0             | 1      |
| `eslint/no-nested-ternary`                            | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 3       | 0      | 0             | 3      |
| `eslint/no-nested-ternary`                            | `packages/lib`          | `RS-packages-lib`          | 2       | 0      | 0             | 2      |
| `eslint/no-nested-ternary`                            | `packages/missionary`   | `RS-packages-missionary`   | 9       | 0      | 0             | 9      |
| `eslint/no-nested-ternary`                            | `packages/mock-data`    | `RS-packages-mock-data`    | 1       | 0      | 0             | 1      |
| `eslint/no-nested-ternary`                            | `packages/ui`           | `RS-packages-ui`           | 29      | 0      | 0             | 29     |
| `eslint/no-nested-ternary`                            | `scripts`               | `RS-scripts`               | 0       | 0      | 32            | 32     |
| `eslint/no-nested-ternary`                            | `tests`                 | `RS-tests`                 | 0       | 88     | 0             | 88     |
| `eslint/no-nested-ternary`                            | `tooling/eslint-config` | `RS-tooling-eslint-config` | 0       | 0      | 1             | 1      |
| `eslint/no-new`                                       | All eligible workspaces | `RS-javascript`            | 1       | 0      | 2             | 3      |
| `eslint/no-new-func`                                  | `tests`                 | `RS-tests`                 | 0       | 3      | 0             | 3      |
| `eslint/no-new-wrappers`                              | `tests`                 | `RS-tests`                 | 0       | 2      | 0             | 2      |
| `eslint/no-param-reassign`                            | All eligible workspaces | `RS-javascript`            | 24      | 2      | 3             | 29     |
| `eslint/no-promise-executor-return`                   | All eligible workspaces | `RS-javascript`            | 1       | 77     | 7             | 85     |
| `eslint/no-proto`                                     | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `eslint/no-regex-spaces`                              | All eligible workspaces | `RS-javascript`            | 0       | 19     | 4             | 23     |
| `eslint/no-script-url`                                | All eligible workspaces | `RS-javascript`            | 0       | 26     | 0             | 26     |
| `eslint/no-sequences`                                 | `tests`                 | `RS-tests`                 | 0       | 32     | 0             | 32     |
| `eslint/no-shadow`                                    | `apps/admin`            | `RS-apps-admin`            | 1       | 0      | 0             | 1      |
| `eslint/no-shadow`                                    | `apps/donor`            | `RS-apps-donor`            | 1       | 0      | 0             | 1      |
| `eslint/no-shadow`                                    | `apps/factory-console`  | `RS-apps-factory-console`  | 2       | 1      | 0             | 3      |
| `eslint/no-shadow`                                    | `apps/missionary`       | `RS-apps-missionary`       | 1       | 0      | 0             | 1      |
| `eslint/no-shadow`                                    | `packages/api`          | `RS-packages-api`          | 3       | 1      | 0             | 4      |
| `eslint/no-shadow`                                    | `packages/auth`         | `RS-packages-auth`         | 1       | 0      | 0             | 1      |
| `eslint/no-shadow`                                    | `packages/ui`           | `RS-packages-ui`           | 10      | 0      | 0             | 10     |
| `eslint/no-shadow`                                    | `scripts`               | `RS-scripts`               | 0       | 0      | 14            | 14     |
| `eslint/no-shadow`                                    | `tests`                 | `RS-tests`                 | 0       | 82     | 0             | 82     |
| `eslint/no-shadow`                                    | `tooling/quality`       | `RS-tooling-quality`       | 0       | 0      | 1             | 1      |
| `eslint/no-sparse-arrays`                             | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `eslint/no-template-curly-in-string`                  | `scripts`               | `RS-scripts`               | 0       | 0      | 3             | 3      |
| `eslint/no-template-curly-in-string`                  | `tests`                 | `RS-tests`                 | 0       | 230    | 0             | 230    |
| `eslint/no-throw-literal`                             | `tests`                 | `RS-tests`                 | 0       | 4      | 0             | 4      |
| `eslint/no-unmodified-loop-condition`                 | All eligible workspaces | `RS-javascript`            | 2       | 2      | 0             | 4      |
| `eslint/no-unsafe-finally`                            | All eligible workspaces | `RS-javascript`            | 0       | 3      | 3             | 6      |
| `eslint/no-unsafe-optional-chaining`                  | `tests`                 | `RS-tests`                 | 0       | 4      | 0             | 4      |
| `eslint/no-use-before-define`                         | `apps/admin`            | `RS-apps-admin`            | 317     | 0      | 0             | 317    |
| `eslint/no-use-before-define`                         | `apps/donor`            | `RS-apps-donor`            | 21      | 0      | 0             | 21     |
| `eslint/no-use-before-define`                         | `apps/factory-console`  | `RS-apps-factory-console`  | 129     | 0      | 0             | 129    |
| `eslint/no-use-before-define`                         | `apps/missionary`       | `RS-apps-missionary`       | 27      | 0      | 0             | 27     |
| `eslint/no-use-before-define`                         | `packages/api`          | `RS-packages-api`          | 184     | 0      | 0             | 184    |
| `eslint/no-use-before-define`                         | `packages/auth`         | `RS-packages-auth`         | 6       | 0      | 0             | 6      |
| `eslint/no-use-before-define`                         | `packages/config`       | `RS-packages-config`       | 16      | 0      | 0             | 16     |
| `eslint/no-use-before-define`                         | `packages/database`     | `RS-packages-database`     | 4       | 0      | 0             | 4      |
| `eslint/no-use-before-define`                         | `packages/email`        | `RS-packages-email`        | 2       | 0      | 0             | 2      |
| `eslint/no-use-before-define`                         | `packages/env`          | `RS-packages-env`          | 6       | 0      | 0             | 6      |
| `eslint/no-use-before-define`                         | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 1       | 0      | 0             | 1      |
| `eslint/no-use-before-define`                         | `packages/graphql`      | `RS-packages-graphql`      | 19      | 0      | 0             | 19     |
| `eslint/no-use-before-define`                         | `packages/lib`          | `RS-packages-lib`          | 22      | 0      | 0             | 22     |
| `eslint/no-use-before-define`                         | `packages/missionary`   | `RS-packages-missionary`   | 7       | 0      | 0             | 7      |
| `eslint/no-use-before-define`                         | `packages/ui`           | `RS-packages-ui`           | 96      | 0      | 0             | 96     |
| `eslint/no-use-before-define`                         | `scripts`               | `RS-scripts`               | 0       | 0      | 67            | 67     |
| `eslint/no-use-before-define`                         | `tests`                 | `RS-tests`                 | 0       | 87     | 0             | 87     |
| `eslint/no-use-before-define`                         | `tooling/eslint-config` | `RS-tooling-eslint-config` | 0       | 0      | 3             | 3      |
| `eslint/no-useless-concat`                            | `tests`                 | `RS-tests`                 | 0       | 5      | 0             | 5      |
| `eslint/no-useless-escape`                            | All eligible workspaces | `RS-javascript`            | 1       | 6      | 2             | 9      |
| `eslint/no-useless-return`                            | All eligible workspaces | `RS-javascript`            | 2       | 3      | 0             | 5      |
| `eslint/no-void`                                      | `apps/admin`            | `RS-apps-admin`            | 82      | 0      | 0             | 82     |
| `eslint/no-void`                                      | `apps/donor`            | `RS-apps-donor`            | 4       | 0      | 0             | 4      |
| `eslint/no-void`                                      | `apps/factory-console`  | `RS-apps-factory-console`  | 13      | 0      | 0             | 13     |
| `eslint/no-void`                                      | `apps/missionary`       | `RS-apps-missionary`       | 6       | 0      | 0             | 6      |
| `eslint/no-void`                                      | `scripts`               | `RS-scripts`               | 0       | 0      | 1             | 1      |
| `eslint/no-void`                                      | `tests`                 | `RS-tests`                 | 0       | 9      | 0             | 9      |
| `eslint/object-shorthand`                             | All eligible workspaces | `RS-javascript`            | 50      | 0      | 0             | 50     |
| `eslint/one-var`                                      | All eligible workspaces | `RS-javascript`            | 2       | 22     | 19            | 43     |
| `eslint/prefer-arrow-callback`                        | All eligible workspaces | `RS-javascript`            | 7       | 14     | 0             | 21     |
| `eslint/prefer-object-has-own`                        | All eligible workspaces | `RS-javascript`            | 7       | 1      | 3             | 11     |
| `eslint/prefer-object-spread`                         | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `eslint/prefer-regex-literals`                        | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `eslint/prefer-template`                              | `(root)`                | `RS-root`                  | 0       | 0      | 1             | 1      |
| `eslint/prefer-template`                              | `apps/admin`            | `RS-apps-admin`            | 32      | 0      | 0             | 32     |
| `eslint/prefer-template`                              | `apps/factory-console`  | `RS-apps-factory-console`  | 0       | 2      | 0             | 2      |
| `eslint/prefer-template`                              | `packages/api`          | `RS-packages-api`          | 0       | 1      | 0             | 1      |
| `eslint/prefer-template`                              | `packages/lib`          | `RS-packages-lib`          | 1       | 0      | 0             | 1      |
| `eslint/prefer-template`                              | `scripts`               | `RS-scripts`               | 0       | 0      | 106           | 106    |
| `eslint/prefer-template`                              | `tests`                 | `RS-tests`                 | 0       | 219    | 0             | 219    |
| `eslint/preserve-caught-error`                        | All eligible workspaces | `RS-javascript`            | 2       | 0      | 18            | 20     |
| `eslint/radix`                                        | All eligible workspaces | `RS-javascript`            | 12      | 0      | 0             | 12     |
| `eslint/sort-vars`                                    | All eligible workspaces | `RS-javascript`            | 2       | 9      | 14            | 25     |
| `eslint/unicode-bom`                                  | All eligible workspaces | `RS-javascript`            | 3       | 2      | 0             | 5      |
| `import/consistent-type-specifier-style`              | `(root)`                | `RS-root`                  | 0       | 0      | 3             | 3      |
| `import/consistent-type-specifier-style`              | `apps/admin`            | `RS-apps-admin`            | 177     | 0      | 0             | 177    |
| `import/consistent-type-specifier-style`              | `apps/donor`            | `RS-apps-donor`            | 24      | 0      | 0             | 24     |
| `import/consistent-type-specifier-style`              | `apps/factory-console`  | `RS-apps-factory-console`  | 58      | 12     | 0             | 70     |
| `import/consistent-type-specifier-style`              | `apps/missionary`       | `RS-apps-missionary`       | 21      | 0      | 0             | 21     |
| `import/consistent-type-specifier-style`              | `packages/api`          | `RS-packages-api`          | 271     | 13     | 0             | 284    |
| `import/consistent-type-specifier-style`              | `packages/auth`         | `RS-packages-auth`         | 8       | 0      | 0             | 8      |
| `import/consistent-type-specifier-style`              | `packages/config`       | `RS-packages-config`       | 3       | 0      | 0             | 3      |
| `import/consistent-type-specifier-style`              | `packages/database`     | `RS-packages-database`     | 16      | 0      | 0             | 16     |
| `import/consistent-type-specifier-style`              | `packages/email`        | `RS-packages-email`        | 4       | 0      | 0             | 4      |
| `import/consistent-type-specifier-style`              | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 10      | 0      | 0             | 10     |
| `import/consistent-type-specifier-style`              | `packages/graphql`      | `RS-packages-graphql`      | 6       | 0      | 0             | 6      |
| `import/consistent-type-specifier-style`              | `packages/lib`          | `RS-packages-lib`          | 14      | 0      | 0             | 14     |
| `import/consistent-type-specifier-style`              | `packages/missionary`   | `RS-packages-missionary`   | 2       | 0      | 0             | 2      |
| `import/consistent-type-specifier-style`              | `packages/ui`           | `RS-packages-ui`           | 121     | 0      | 0             | 121    |
| `import/consistent-type-specifier-style`              | `tests`                 | `RS-tests`                 | 0       | 227    | 0             | 227    |
| `import/first`                                        | `packages/api`          | `RS-packages-api`          | 1       | 15     | 0             | 16     |
| `import/first`                                        | `packages/auth`         | `RS-packages-auth`         | 2       | 4      | 0             | 6      |
| `import/first`                                        | `packages/lib`          | `RS-packages-lib`          | 1       | 0      | 0             | 1      |
| `import/first`                                        | `packages/mock-data`    | `RS-packages-mock-data`    | 3       | 0      | 0             | 3      |
| `import/first`                                        | `packages/ui`           | `RS-packages-ui`           | 1       | 0      | 0             | 1      |
| `import/first`                                        | `tests`                 | `RS-tests`                 | 0       | 267    | 0             | 267    |
| `import/namespace`                                    | All eligible workspaces | `RS-imports`               | 9       | 0      | 0             | 9      |
| `import/newline-after-import`                         | `apps/admin`            | `RS-apps-admin`            | 20      | 0      | 0             | 20     |
| `import/newline-after-import`                         | `packages/api`          | `RS-packages-api`          | 0       | 3      | 0             | 3      |
| `import/newline-after-import`                         | `packages/missionary`   | `RS-packages-missionary`   | 2       | 0      | 0             | 2      |
| `import/newline-after-import`                         | `packages/ui`           | `RS-packages-ui`           | 17      | 0      | 0             | 17     |
| `import/newline-after-import`                         | `scripts`               | `RS-scripts`               | 0       | 0      | 2             | 2      |
| `import/newline-after-import`                         | `tests`                 | `RS-tests`                 | 0       | 61     | 0             | 61     |
| `import/no-cycle`                                     | `packages/api`          | `RS-packages-api`          | 2       | 0      | 0             | 2      |
| `import/no-empty-named-blocks`                        | `packages/ui`           | `RS-packages-ui`           | 3       | 0      | 0             | 3      |
| `import/no-mutable-exports`                           | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `import/no-named-as-default`                          | All eligible workspaces | `RS-imports`               | 9       | 38     | 0             | 47     |
| `import/no-named-as-default-member`                   | All eligible workspaces | `RS-imports`               | 1       | 47     | 5             | 53     |
| `import/no-named-default`                             | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `jsdoc/check-tag-names`                               | `tests`                 | `RS-tests`                 | 0       | 251    | 0             | 251    |
| `jsdoc/require-param-description`                     | All eligible workspaces | `RS-jsdoc`                 | 0       | 0      | 14            | 14     |
| `jsdoc/require-returns-description`                   | All eligible workspaces | `RS-jsdoc`                 | 1       | 0      | 2             | 3      |
| `jsdoc/require-yields`                                | `scripts`               | `RS-scripts`               | 0       | 0      | 2             | 2      |
| `jsx-a11y/alt-text`                                   | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `jsx-a11y/anchor-has-content`                         | All eligible workspaces | `RS-accessibility`         | 2       | 17     | 0             | 19     |
| `jsx-a11y/click-events-have-key-events`               | All eligible workspaces | `RS-accessibility`         | 3       | 1      | 0             | 4      |
| `jsx-a11y/control-has-associated-label`               | All eligible workspaces | `RS-accessibility`         | 10      | 11     | 0             | 21     |
| `jsx-a11y/heading-has-content`                        | All eligible workspaces | `RS-accessibility`         | 2       | 0      | 0             | 2      |
| `jsx-a11y/label-has-associated-control`               | All eligible workspaces | `RS-accessibility`         | 8       | 9      | 0             | 17     |
| `jsx-a11y/media-has-caption`                          | `apps/missionary`       | `RS-apps-missionary`       | 1       | 0      | 0             | 1      |
| `jsx-a11y/no-noninteractive-element-interactions`     | All eligible workspaces | `RS-accessibility`         | 4       | 1      | 0             | 5      |
| `jsx-a11y/no-noninteractive-tabindex`                 | All eligible workspaces | `RS-accessibility`         | 3       | 4      | 0             | 7      |
| `jsx-a11y/no-redundant-roles`                         | `apps/admin`            | `RS-apps-admin`            | 1       | 0      | 0             | 1      |
| `jsx-a11y/no-static-element-interactions`             | All eligible workspaces | `RS-accessibility`         | 2       | 1      | 0             | 3      |
| `jsx-a11y/role-has-required-aria-props`               | `apps/donor`            | `RS-apps-donor`            | 1       | 0      | 0             | 1      |
| `node/callback-return`                                | All eligible workspaces | `RS-node`                  | 2       | 3      | 9             | 14     |
| `oxc/branches-sharing-code`                           | All eligible workspaces | `RS-oxc`                   | 0       | 2      | 3             | 5      |
| `oxc/no-accumulating-spread`                          | All eligible workspaces | `RS-oxc`                   | 1       | 0      | 2             | 3      |
| `playwright/consistent-spacing-between-blocks`        | `tests`                 | `RS-tests`                 | 0       | 9      | 0             | 9      |
| `playwright/expect-expect`                            | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `playwright/missing-playwright-await`                 | `tests`                 | `RS-tests`                 | 0       | 33     | 0             | 33     |
| `playwright/no-conditional-expect`                    | `tests`                 | `RS-tests`                 | 0       | 222    | 0             | 222    |
| `playwright/no-conditional-in-test`                   | All eligible workspaces | `RS-playwright`            | 0       | 80     | 0             | 80     |
| `playwright/no-networkidle`                           | `tests`                 | `RS-tests`                 | 0       | 11     | 0             | 11     |
| `playwright/no-useless-not`                           | All eligible workspaces | `RS-playwright`            | 0       | 6      | 0             | 6      |
| `playwright/no-wait-for-selector`                     | `tests`                 | `RS-tests`                 | 0       | 3      | 0             | 3      |
| `playwright/prefer-hooks-in-order`                    | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `playwright/prefer-locator`                           | `tests`                 | `RS-tests`                 | 0       | 4      | 0             | 4      |
| `playwright/prefer-to-have-count`                     | `tests`                 | `RS-tests`                 | 0       | 3      | 0             | 3      |
| `playwright/prefer-to-have-length`                    | `apps/factory-console`  | `RS-apps-factory-console`  | 0       | 1      | 0             | 1      |
| `playwright/prefer-web-first-assertions`              | `tests`                 | `RS-tests`                 | 0       | 3      | 0             | 3      |
| `playwright/valid-describe-callback`                  | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `playwright/valid-expect`                             | `tests`                 | `RS-tests`                 | 0       | 4      | 0             | 4      |
| `promise/always-return`                               | All eligible workspaces | `RS-promise-safety`        | 13      | 1      | 3             | 17     |
| `promise/catch-or-return`                             | All eligible workspaces | `RS-promise-safety`        | 2       | 2      | 2             | 6      |
| `promise/no-callback-in-promise`                      | `apps/donor`            | `RS-apps-donor`            | 1       | 0      | 0             | 1      |
| `promise/param-names`                                 | All eligible workspaces | `RS-promise-safety`        | 1       | 43     | 1             | 45     |
| `promise/prefer-await-to-callbacks`                   | All eligible workspaces | `RS-promise-safety`        | 18      | 47     | 28            | 93     |
| `promise/prefer-catch`                                | All eligible workspaces | `RS-promise-safety`        | 10      | 33     | 2             | 45     |
| `query/exhaustive-deps`                               | All eligible workspaces | `RS-tanstack-query`        | 5       | 0      | 0             | 5      |
| `query/no-unstable-deps`                              | `packages/database`     | `RS-packages-database`     | 3       | 0      | 0             | 3      |
| `react/button-has-type`                               | All eligible workspaces | `RS-react`                 | 7       | 22     | 0             | 29     |
| `react/exhaustive-effect-dependencies`                | All eligible workspaces | `RS-react`                 | 19      | 0      | 0             | 19     |
| `react/hook-use-state`                                | All eligible workspaces | `RS-react`                 | 17      | 3      | 0             | 20     |
| `react/iframe-missing-sandbox`                        | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `react/incompatible-library`                          | `packages/ui`           | `RS-packages-ui`           | 1       | 0      | 0             | 1      |
| `react/jsx-curly-brace-presence`                      | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `react/jsx-no-constructed-context-values`             | All eligible workspaces | `RS-react`                 | 1       | 7      | 0             | 8      |
| `react/jsx-no-useless-fragment`                       | All eligible workspaces | `RS-react`                 | 20      | 21     | 0             | 41     |
| `react/memo-dependencies`                             | All eligible workspaces | `RS-react`                 | 3       | 0      | 0             | 3      |
| `react/no-clone-element`                              | All eligible workspaces | `RS-react`                 | 1       | 2      | 0             | 3      |
| `react/no-danger`                                     | `tests`                 | `RS-tests`                 | 0       | 3      | 0             | 3      |
| `react/no-object-type-as-default-prop`                | All eligible workspaces | `RS-react`                 | 12      | 8      | 0             | 20     |
| `react/no-react-children`                             | All eligible workspaces | `RS-react`                 | 2       | 1      | 0             | 3      |
| `react/no-unstable-nested-components`                 | All eligible workspaces | `RS-react`                 | 29      | 5      | 0             | 34     |
| `react/rule-suppression`                              | `apps/admin`            | `RS-apps-admin`            | 1       | 0      | 0             | 1      |
| `react/state-in-constructor`                          | `tests`                 | `RS-tests`                 | 0       | 2      | 0             | 2      |
| `typescript/array-type`                               | `apps/admin`            | `RS-apps-admin`            | 51      | 0      | 0             | 51     |
| `typescript/array-type`                               | `apps/donor`            | `RS-apps-donor`            | 1       | 0      | 0             | 1      |
| `typescript/array-type`                               | `apps/missionary`       | `RS-apps-missionary`       | 2       | 0      | 0             | 2      |
| `typescript/array-type`                               | `packages/api`          | `RS-packages-api`          | 81      | 4      | 0             | 85     |
| `typescript/array-type`                               | `packages/auth`         | `RS-packages-auth`         | 2       | 0      | 0             | 2      |
| `typescript/array-type`                               | `packages/config`       | `RS-packages-config`       | 1       | 0      | 0             | 1      |
| `typescript/array-type`                               | `packages/database`     | `RS-packages-database`     | 14      | 0      | 0             | 14     |
| `typescript/array-type`                               | `packages/email`        | `RS-packages-email`        | 12      | 0      | 0             | 12     |
| `typescript/array-type`                               | `packages/env`          | `RS-packages-env`          | 1       | 0      | 0             | 1      |
| `typescript/array-type`                               | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 20      | 0      | 0             | 20     |
| `typescript/array-type`                               | `packages/graphql`      | `RS-packages-graphql`      | 1       | 0      | 0             | 1      |
| `typescript/array-type`                               | `packages/lib`          | `RS-packages-lib`          | 4       | 0      | 0             | 4      |
| `typescript/array-type`                               | `packages/ui`           | `RS-packages-ui`           | 4       | 0      | 0             | 4      |
| `typescript/array-type`                               | `tests`                 | `RS-tests`                 | 0       | 277    | 0             | 277    |
| `typescript/await-thenable`                           | All eligible workspaces | `RS-typescript`            | 1       | 2      | 0             | 3      |
| `typescript/consistent-return`                        | All eligible workspaces | `RS-typescript`            | 80      | 6      | 1             | 87     |
| `typescript/consistent-type-exports`                  | All eligible workspaces | `RS-typescript`            | 9       | 0      | 0             | 9      |
| `typescript/consistent-type-imports`                  | `packages/api`          | `RS-packages-api`          | 0       | 1      | 0             | 1      |
| `typescript/consistent-type-imports`                  | `tests`                 | `RS-tests`                 | 0       | 110    | 0             | 110    |
| `typescript/dot-notation`                             | All eligible workspaces | `RS-typescript`            | 8       | 1      | 0             | 9      |
| `typescript/method-signature-style`                   | `apps/factory-console`  | `RS-apps-factory-console`  | 3       | 0      | 0             | 3      |
| `typescript/method-signature-style`                   | `packages/api`          | `RS-packages-api`          | 102     | 0      | 0             | 102    |
| `typescript/method-signature-style`                   | `packages/auth`         | `RS-packages-auth`         | 2       | 0      | 0             | 2      |
| `typescript/method-signature-style`                   | `packages/database`     | `RS-packages-database`     | 12      | 0      | 0             | 12     |
| `typescript/method-signature-style`                   | `packages/email`        | `RS-packages-email`        | 11      | 0      | 0             | 11     |
| `typescript/method-signature-style`                   | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 2       | 0      | 0             | 2      |
| `typescript/method-signature-style`                   | `packages/lib`          | `RS-packages-lib`          | 4       | 0      | 0             | 4      |
| `typescript/method-signature-style`                   | `packages/ui`           | `RS-packages-ui`           | 10      | 0      | 0             | 10     |
| `typescript/method-signature-style`                   | `scripts`               | `RS-scripts`               | 0       | 0      | 3             | 3      |
| `typescript/method-signature-style`                   | `tests`                 | `RS-tests`                 | 0       | 38     | 0             | 38     |
| `typescript/no-base-to-string`                        | `apps/admin`            | `RS-apps-admin`            | 15      | 0      | 0             | 15     |
| `typescript/no-base-to-string`                        | `apps/donor`            | `RS-apps-donor`            | 2       | 0      | 0             | 2      |
| `typescript/no-base-to-string`                        | `apps/factory-console`  | `RS-apps-factory-console`  | 0       | 3      | 0             | 3      |
| `typescript/no-base-to-string`                        | `packages/api`          | `RS-packages-api`          | 9       | 0      | 0             | 9      |
| `typescript/no-base-to-string`                        | `packages/database`     | `RS-packages-database`     | 3       | 0      | 0             | 3      |
| `typescript/no-base-to-string`                        | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 1       | 0      | 0             | 1      |
| `typescript/no-base-to-string`                        | `packages/lib`          | `RS-packages-lib`          | 1       | 0      | 0             | 1      |
| `typescript/no-base-to-string`                        | `packages/ui`           | `RS-packages-ui`           | 24      | 0      | 0             | 24     |
| `typescript/no-base-to-string`                        | `tests`                 | `RS-tests`                 | 0       | 172    | 0             | 172    |
| `typescript/no-confusing-void-expression`             | All eligible workspaces | `RS-typescript`            | 4       | 15     | 0             | 19     |
| `typescript/no-deprecated`                            | `apps/admin`            | `RS-apps-admin`            | 29      | 0      | 0             | 29     |
| `typescript/no-deprecated`                            | `apps/donor`            | `RS-apps-donor`            | 2       | 0      | 0             | 2      |
| `typescript/no-deprecated`                            | `apps/factory-console`  | `RS-apps-factory-console`  | 1       | 0      | 0             | 1      |
| `typescript/no-deprecated`                            | `apps/missionary`       | `RS-apps-missionary`       | 1       | 0      | 0             | 1      |
| `typescript/no-deprecated`                            | `packages/api`          | `RS-packages-api`          | 165     | 2      | 0             | 167    |
| `typescript/no-deprecated`                            | `packages/auth`         | `RS-packages-auth`         | 3       | 6      | 0             | 9      |
| `typescript/no-deprecated`                            | `packages/database`     | `RS-packages-database`     | 1       | 0      | 0             | 1      |
| `typescript/no-deprecated`                            | `packages/env`          | `RS-packages-env`          | 21      | 0      | 0             | 21     |
| `typescript/no-deprecated`                            | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 1       | 0      | 0             | 1      |
| `typescript/no-deprecated`                            | `packages/ui`           | `RS-packages-ui`           | 39      | 0      | 0             | 39     |
| `typescript/no-deprecated`                            | `tests`                 | `RS-tests`                 | 0       | 48     | 0             | 48     |
| `typescript/no-duplicate-type-constituents`           | All eligible workspaces | `RS-typescript`            | 1       | 1      | 0             | 2      |
| `typescript/no-dynamic-delete`                        | All eligible workspaces | `RS-typescript`            | 1       | 30     | 6             | 37     |
| `typescript/no-floating-promises`                     | `apps/admin`            | `RS-apps-admin`            | 61      | 0      | 0             | 61     |
| `typescript/no-floating-promises`                     | `apps/donor`            | `RS-apps-donor`            | 2       | 0      | 0             | 2      |
| `typescript/no-floating-promises`                     | `apps/factory-console`  | `RS-apps-factory-console`  | 7       | 0      | 0             | 7      |
| `typescript/no-floating-promises`                     | `apps/missionary`       | `RS-apps-missionary`       | 23      | 0      | 0             | 23     |
| `typescript/no-floating-promises`                     | `packages/database`     | `RS-packages-database`     | 7       | 0      | 0             | 7      |
| `typescript/no-floating-promises`                     | `packages/lib`          | `RS-packages-lib`          | 3       | 0      | 0             | 3      |
| `typescript/no-floating-promises`                     | `packages/missionary`   | `RS-packages-missionary`   | 3       | 0      | 0             | 3      |
| `typescript/no-floating-promises`                     | `packages/ui`           | `RS-packages-ui`           | 22      | 0      | 0             | 22     |
| `typescript/no-floating-promises`                     | `tests`                 | `RS-tests`                 | 0       | 56     | 0             | 56     |
| `typescript/no-generated-empty-object-type`           | All eligible workspaces | `RS-typescript`            | 2       | 1      | 0             | 3      |
| `typescript/no-implied-eval`                          | `tests`                 | `RS-tests`                 | 0       | 3      | 0             | 3      |
| `typescript/no-import-type-side-effects`              | All eligible workspaces | `RS-typescript`            | 36      | 10     | 0             | 46     |
| `typescript/no-inferrable-types`                      | All eligible workspaces | `RS-typescript`            | 4       | 3      | 0             | 7      |
| `typescript/no-invalid-void-type`                     | All eligible workspaces | `RS-typescript`            | 14      | 4      | 0             | 18     |
| `typescript/no-misused-promises`                      | All eligible workspaces | `RS-typescript`            | 58      | 12     | 0             | 70     |
| `typescript/no-misused-spread`                        | All eligible workspaces | `RS-typescript`            | 2       | 13     | 0             | 15     |
| `typescript/no-non-null-assertion`                    | `apps/admin`            | `RS-apps-admin`            | 29      | 0      | 0             | 29     |
| `typescript/no-non-null-assertion`                    | `apps/donor`            | `RS-apps-donor`            | 8       | 0      | 0             | 8      |
| `typescript/no-non-null-assertion`                    | `apps/factory-console`  | `RS-apps-factory-console`  | 6       | 9      | 0             | 15     |
| `typescript/no-non-null-assertion`                    | `apps/missionary`       | `RS-apps-missionary`       | 6       | 0      | 0             | 6      |
| `typescript/no-non-null-assertion`                    | `packages/api`          | `RS-packages-api`          | 46      | 21     | 0             | 67     |
| `typescript/no-non-null-assertion`                    | `packages/auth`         | `RS-packages-auth`         | 3       | 0      | 0             | 3      |
| `typescript/no-non-null-assertion`                    | `packages/database`     | `RS-packages-database`     | 1       | 0      | 0             | 1      |
| `typescript/no-non-null-assertion`                    | `packages/email`        | `RS-packages-email`        | 1       | 0      | 0             | 1      |
| `typescript/no-non-null-assertion`                    | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 7       | 0      | 0             | 7      |
| `typescript/no-non-null-assertion`                    | `packages/missionary`   | `RS-packages-missionary`   | 3       | 0      | 0             | 3      |
| `typescript/no-non-null-assertion`                    | `packages/ui`           | `RS-packages-ui`           | 5       | 0      | 0             | 5      |
| `typescript/no-non-null-assertion`                    | `scripts`               | `RS-scripts`               | 0       | 0      | 1             | 1      |
| `typescript/no-non-null-assertion`                    | `tests`                 | `RS-tests`                 | 0       | 2,441  | 0             | 2,441  |
| `typescript/no-redundant-type-constituents`           | All eligible workspaces | `RS-typescript`            | 18      | 9      | 0             | 27     |
| `typescript/no-unnecessary-boolean-literal-compare`   | All eligible workspaces | `RS-typescript`            | 39      | 2      | 0             | 41     |
| `typescript/no-unnecessary-template-expression`       | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `typescript/no-unnecessary-type-arguments`            | All eligible workspaces | `RS-typescript`            | 27      | 7      | 0             | 34     |
| `typescript/no-unnecessary-type-assertion`            | `apps/admin`            | `RS-apps-admin`            | 34      | 0      | 0             | 34     |
| `typescript/no-unnecessary-type-assertion`            | `apps/donor`            | `RS-apps-donor`            | 1       | 0      | 0             | 1      |
| `typescript/no-unnecessary-type-assertion`            | `apps/factory-console`  | `RS-apps-factory-console`  | 5       | 7      | 0             | 12     |
| `typescript/no-unnecessary-type-assertion`            | `apps/missionary`       | `RS-apps-missionary`       | 5       | 0      | 0             | 5      |
| `typescript/no-unnecessary-type-assertion`            | `packages/api`          | `RS-packages-api`          | 106     | 7      | 0             | 113    |
| `typescript/no-unnecessary-type-assertion`            | `packages/auth`         | `RS-packages-auth`         | 4       | 1      | 0             | 5      |
| `typescript/no-unnecessary-type-assertion`            | `packages/database`     | `RS-packages-database`     | 8       | 0      | 0             | 8      |
| `typescript/no-unnecessary-type-assertion`            | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 6       | 0      | 0             | 6      |
| `typescript/no-unnecessary-type-assertion`            | `packages/graphql`      | `RS-packages-graphql`      | 19      | 0      | 0             | 19     |
| `typescript/no-unnecessary-type-assertion`            | `packages/lib`          | `RS-packages-lib`          | 3       | 0      | 0             | 3      |
| `typescript/no-unnecessary-type-assertion`            | `packages/ui`           | `RS-packages-ui`           | 28      | 0      | 0             | 28     |
| `typescript/no-unnecessary-type-assertion`            | `tests`                 | `RS-tests`                 | 0       | 328    | 0             | 328    |
| `typescript/no-unnecessary-type-conversion`           | All eligible workspaces | `RS-typescript`            | 42      | 47     | 1             | 90     |
| `typescript/no-unnecessary-type-parameters`           | All eligible workspaces | `RS-typescript`            | 9       | 6      | 0             | 15     |
| `typescript/no-unsafe-argument`                       | `apps/admin`            | `RS-apps-admin`            | 6       | 0      | 0             | 6      |
| `typescript/no-unsafe-argument`                       | `apps/donor`            | `RS-apps-donor`            | 2       | 0      | 0             | 2      |
| `typescript/no-unsafe-argument`                       | `packages/api`          | `RS-packages-api`          | 13      | 0      | 0             | 13     |
| `typescript/no-unsafe-argument`                       | `packages/graphql`      | `RS-packages-graphql`      | 12      | 0      | 0             | 12     |
| `typescript/no-unsafe-argument`                       | `packages/lib`          | `RS-packages-lib`          | 13      | 0      | 0             | 13     |
| `typescript/no-unsafe-argument`                       | `packages/ui`           | `RS-packages-ui`           | 3       | 0      | 0             | 3      |
| `typescript/no-unsafe-argument`                       | `scripts`               | `RS-scripts`               | 0       | 0      | 2             | 2      |
| `typescript/no-unsafe-argument`                       | `tests`                 | `RS-tests`                 | 0       | 305    | 0             | 305    |
| `typescript/no-unsafe-argument`                       | `tooling/quality`       | `RS-tooling-quality`       | 0       | 0      | 1             | 1      |
| `typescript/no-unsafe-assignment`                     | `(root)`                | `RS-root`                  | 0       | 0      | 1             | 1      |
| `typescript/no-unsafe-assignment`                     | `apps/admin`            | `RS-apps-admin`            | 17      | 0      | 0             | 17     |
| `typescript/no-unsafe-assignment`                     | `apps/factory-console`  | `RS-apps-factory-console`  | 1       | 17     | 0             | 18     |
| `typescript/no-unsafe-assignment`                     | `apps/missionary`       | `RS-apps-missionary`       | 2       | 0      | 0             | 2      |
| `typescript/no-unsafe-assignment`                     | `packages/api`          | `RS-packages-api`          | 119     | 22     | 0             | 141    |
| `typescript/no-unsafe-assignment`                     | `packages/auth`         | `RS-packages-auth`         | 2       | 2      | 0             | 4      |
| `typescript/no-unsafe-assignment`                     | `packages/database`     | `RS-packages-database`     | 5       | 0      | 0             | 5      |
| `typescript/no-unsafe-assignment`                     | `packages/email`        | `RS-packages-email`        | 1       | 0      | 0             | 1      |
| `typescript/no-unsafe-assignment`                     | `packages/graphql`      | `RS-packages-graphql`      | 15      | 0      | 0             | 15     |
| `typescript/no-unsafe-assignment`                     | `packages/lib`          | `RS-packages-lib`          | 7       | 0      | 0             | 7      |
| `typescript/no-unsafe-assignment`                     | `packages/missionary`   | `RS-packages-missionary`   | 6       | 0      | 0             | 6      |
| `typescript/no-unsafe-assignment`                     | `packages/ui`           | `RS-packages-ui`           | 8       | 0      | 0             | 8      |
| `typescript/no-unsafe-assignment`                     | `scripts`               | `RS-scripts`               | 0       | 0      | 1             | 1      |
| `typescript/no-unsafe-assignment`                     | `tests`                 | `RS-tests`                 | 0       | 1,873  | 0             | 1,873  |
| `typescript/no-unsafe-call`                           | `(root)`                | `RS-root`                  | 0       | 0      | 1             | 1      |
| `typescript/no-unsafe-call`                           | `apps/admin`            | `RS-apps-admin`            | 5       | 0      | 0             | 5      |
| `typescript/no-unsafe-call`                           | `apps/donor`            | `RS-apps-donor`            | 2       | 0      | 0             | 2      |
| `typescript/no-unsafe-call`                           | `packages/api`          | `RS-packages-api`          | 2       | 0      | 0             | 2      |
| `typescript/no-unsafe-call`                           | `packages/auth`         | `RS-packages-auth`         | 0       | 2      | 0             | 2      |
| `typescript/no-unsafe-call`                           | `tests`                 | `RS-tests`                 | 0       | 722    | 0             | 722    |
| `typescript/no-unsafe-enum-comparison`                | All eligible workspaces | `RS-typescript`            | 4       | 0      | 0             | 4      |
| `typescript/no-unsafe-member-access`                  | `(root)`                | `RS-root`                  | 0       | 0      | 2             | 2      |
| `typescript/no-unsafe-member-access`                  | `apps/admin`            | `RS-apps-admin`            | 20      | 0      | 0             | 20     |
| `typescript/no-unsafe-member-access`                  | `apps/donor`            | `RS-apps-donor`            | 2       | 0      | 0             | 2      |
| `typescript/no-unsafe-member-access`                  | `apps/factory-console`  | `RS-apps-factory-console`  | 3       | 16     | 0             | 19     |
| `typescript/no-unsafe-member-access`                  | `apps/missionary`       | `RS-apps-missionary`       | 1       | 0      | 0             | 1      |
| `typescript/no-unsafe-member-access`                  | `packages/api`          | `RS-packages-api`          | 12      | 13     | 0             | 25     |
| `typescript/no-unsafe-member-access`                  | `packages/auth`         | `RS-packages-auth`         | 0       | 4      | 0             | 4      |
| `typescript/no-unsafe-member-access`                  | `packages/database`     | `RS-packages-database`     | 2       | 0      | 0             | 2      |
| `typescript/no-unsafe-member-access`                  | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 1       | 0      | 0             | 1      |
| `typescript/no-unsafe-member-access`                  | `packages/graphql`      | `RS-packages-graphql`      | 4       | 0      | 0             | 4      |
| `typescript/no-unsafe-member-access`                  | `packages/lib`          | `RS-packages-lib`          | 10      | 0      | 0             | 10     |
| `typescript/no-unsafe-member-access`                  | `packages/missionary`   | `RS-packages-missionary`   | 3       | 0      | 0             | 3      |
| `typescript/no-unsafe-member-access`                  | `packages/ui`           | `RS-packages-ui`           | 5       | 0      | 0             | 5      |
| `typescript/no-unsafe-member-access`                  | `tests`                 | `RS-tests`                 | 0       | 2,274  | 0             | 2,274  |
| `typescript/no-unsafe-member-access`                  | `tooling/quality`       | `RS-tooling-quality`       | 0       | 0      | 2             | 2      |
| `typescript/no-unsafe-return`                         | `(root)`                | `RS-root`                  | 0       | 0      | 1             | 1      |
| `typescript/no-unsafe-return`                         | `apps/admin`            | `RS-apps-admin`            | 12      | 0      | 0             | 12     |
| `typescript/no-unsafe-return`                         | `apps/donor`            | `RS-apps-donor`            | 2       | 0      | 0             | 2      |
| `typescript/no-unsafe-return`                         | `apps/factory-console`  | `RS-apps-factory-console`  | 2       | 1      | 0             | 3      |
| `typescript/no-unsafe-return`                         | `apps/missionary`       | `RS-apps-missionary`       | 3       | 0      | 0             | 3      |
| `typescript/no-unsafe-return`                         | `packages/api`          | `RS-packages-api`          | 7       | 3      | 0             | 10     |
| `typescript/no-unsafe-return`                         | `packages/database`     | `RS-packages-database`     | 2       | 0      | 0             | 2      |
| `typescript/no-unsafe-return`                         | `packages/lib`          | `RS-packages-lib`          | 3       | 0      | 0             | 3      |
| `typescript/no-unsafe-return`                         | `packages/ui`           | `RS-packages-ui`           | 7       | 0      | 0             | 7      |
| `typescript/no-unsafe-return`                         | `tests`                 | `RS-tests`                 | 0       | 404    | 0             | 404    |
| `typescript/no-unsafe-type-assertion`                 | `(root)`                | `RS-root`                  | 0       | 0      | 4             | 4      |
| `typescript/no-unsafe-type-assertion`                 | `apps/admin`            | `RS-apps-admin`            | 188     | 0      | 0             | 188    |
| `typescript/no-unsafe-type-assertion`                 | `apps/donor`            | `RS-apps-donor`            | 14      | 0      | 0             | 14     |
| `typescript/no-unsafe-type-assertion`                 | `apps/factory-console`  | `RS-apps-factory-console`  | 26      | 48     | 0             | 74     |
| `typescript/no-unsafe-type-assertion`                 | `apps/missionary`       | `RS-apps-missionary`       | 9       | 0      | 0             | 9      |
| `typescript/no-unsafe-type-assertion`                 | `packages/api`          | `RS-packages-api`          | 249     | 61     | 0             | 310    |
| `typescript/no-unsafe-type-assertion`                 | `packages/auth`         | `RS-packages-auth`         | 10      | 10     | 0             | 20     |
| `typescript/no-unsafe-type-assertion`                 | `packages/config`       | `RS-packages-config`       | 3       | 0      | 0             | 3      |
| `typescript/no-unsafe-type-assertion`                 | `packages/database`     | `RS-packages-database`     | 53      | 0      | 0             | 53     |
| `typescript/no-unsafe-type-assertion`                 | `packages/email`        | `RS-packages-email`        | 1       | 0      | 0             | 1      |
| `typescript/no-unsafe-type-assertion`                 | `packages/env`          | `RS-packages-env`          | 4       | 0      | 0             | 4      |
| `typescript/no-unsafe-type-assertion`                 | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 10      | 0      | 0             | 10     |
| `typescript/no-unsafe-type-assertion`                 | `packages/graphql`      | `RS-packages-graphql`      | 11      | 0      | 0             | 11     |
| `typescript/no-unsafe-type-assertion`                 | `packages/lib`          | `RS-packages-lib`          | 8       | 0      | 0             | 8      |
| `typescript/no-unsafe-type-assertion`                 | `packages/missionary`   | `RS-packages-missionary`   | 5       | 0      | 0             | 5      |
| `typescript/no-unsafe-type-assertion`                 | `packages/mock-data`    | `RS-packages-mock-data`    | 4       | 0      | 0             | 4      |
| `typescript/no-unsafe-type-assertion`                 | `packages/ui`           | `RS-packages-ui`           | 136     | 0      | 0             | 136    |
| `typescript/no-unsafe-type-assertion`                 | `scripts`               | `RS-scripts`               | 0       | 0      | 9             | 9      |
| `typescript/no-unsafe-type-assertion`                 | `tests`                 | `RS-tests`                 | 0       | 2,074  | 0             | 2,074  |
| `typescript/no-useless-default-assignment`            | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `typescript/only-throw-error`                         | All eligible workspaces | `RS-typescript`            | 1       | 9      | 0             | 10     |
| `typescript/parameter-properties`                     | All eligible workspaces | `RS-typescript`            | 20      | 50     | 0             | 70     |
| `typescript/prefer-find`                              | All eligible workspaces | `RS-typescript`            | 1       | 1      | 0             | 2      |
| `typescript/prefer-for-of`                            | `packages/auth`         | `RS-packages-auth`         | 1       | 0      | 0             | 1      |
| `typescript/prefer-function-type`                     | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 1       | 0      | 0             | 1      |
| `typescript/prefer-includes`                          | `tests`                 | `RS-tests`                 | 0       | 39     | 0             | 39     |
| `typescript/prefer-nullish-coalescing`                | All eligible workspaces | `RS-typescript`            | 48      | 3      | 0             | 51     |
| `typescript/prefer-promise-reject-errors`             | `tests`                 | `RS-tests`                 | 0       | 5      | 0             | 5      |
| `typescript/prefer-readonly`                          | All eligible workspaces | `RS-typescript`            | 12      | 17     | 0             | 29     |
| `typescript/prefer-reduce-type-parameter`             | `packages/ui`           | `RS-packages-ui`           | 1       | 0      | 0             | 1      |
| `typescript/prefer-regexp-exec`                       | All eligible workspaces | `RS-typescript`            | 4       | 83     | 0             | 87     |
| `typescript/prefer-string-starts-ends-with`           | All eligible workspaces | `RS-typescript`            | 1       | 10     | 0             | 11     |
| `typescript/require-array-sort-compare`               | All eligible workspaces | `RS-typescript`            | 2       | 36     | 0             | 38     |
| `typescript/restrict-plus-operands`                   | All eligible workspaces | `RS-typescript`            | 0       | 3      | 0             | 3      |
| `typescript/restrict-template-expressions`            | All eligible workspaces | `RS-typescript`            | 12      | 23     | 5             | 40     |
| `typescript/return-await`                             | `apps/admin`            | `RS-apps-admin`            | 72      | 0      | 0             | 72     |
| `typescript/return-await`                             | `apps/donor`            | `RS-apps-donor`            | 4       | 0      | 0             | 4      |
| `typescript/return-await`                             | `apps/factory-console`  | `RS-apps-factory-console`  | 3       | 0      | 0             | 3      |
| `typescript/return-await`                             | `apps/missionary`       | `RS-apps-missionary`       | 3       | 0      | 0             | 3      |
| `typescript/return-await`                             | `packages/api`          | `RS-packages-api`          | 121     | 0      | 0             | 121    |
| `typescript/return-await`                             | `packages/auth`         | `RS-packages-auth`         | 4       | 0      | 0             | 4      |
| `typescript/return-await`                             | `packages/database`     | `RS-packages-database`     | 25      | 0      | 0             | 25     |
| `typescript/return-await`                             | `packages/email`        | `RS-packages-email`        | 1       | 0      | 0             | 1      |
| `typescript/return-await`                             | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 24      | 0      | 0             | 24     |
| `typescript/return-await`                             | `packages/graphql`      | `RS-packages-graphql`      | 7       | 0      | 0             | 7      |
| `typescript/return-await`                             | `packages/lib`          | `RS-packages-lib`          | 3       | 0      | 0             | 3      |
| `typescript/return-await`                             | `packages/ui`           | `RS-packages-ui`           | 1       | 0      | 0             | 1      |
| `typescript/return-await`                             | `tests`                 | `RS-tests`                 | 0       | 152    | 0             | 152    |
| `typescript/strict-boolean-expressions`               | `(root)`                | `RS-root`                  | 0       | 0      | 2             | 2      |
| `typescript/strict-boolean-expressions`               | `apps/admin`            | `RS-apps-admin`            | 112     | 0      | 0             | 112    |
| `typescript/strict-boolean-expressions`               | `apps/donor`            | `RS-apps-donor`            | 27      | 0      | 0             | 27     |
| `typescript/strict-boolean-expressions`               | `apps/factory-console`  | `RS-apps-factory-console`  | 33      | 4      | 0             | 37     |
| `typescript/strict-boolean-expressions`               | `apps/missionary`       | `RS-apps-missionary`       | 11      | 0      | 0             | 11     |
| `typescript/strict-boolean-expressions`               | `packages/api`          | `RS-packages-api`          | 133     | 2      | 0             | 135    |
| `typescript/strict-boolean-expressions`               | `packages/auth`         | `RS-packages-auth`         | 5       | 0      | 0             | 5      |
| `typescript/strict-boolean-expressions`               | `packages/database`     | `RS-packages-database`     | 13      | 0      | 0             | 13     |
| `typescript/strict-boolean-expressions`               | `packages/email`        | `RS-packages-email`        | 9       | 0      | 0             | 9      |
| `typescript/strict-boolean-expressions`               | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 24      | 0      | 0             | 24     |
| `typescript/strict-boolean-expressions`               | `packages/graphql`      | `RS-packages-graphql`      | 24      | 0      | 0             | 24     |
| `typescript/strict-boolean-expressions`               | `packages/lib`          | `RS-packages-lib`          | 22      | 0      | 0             | 22     |
| `typescript/strict-boolean-expressions`               | `packages/missionary`   | `RS-packages-missionary`   | 15      | 0      | 0             | 15     |
| `typescript/strict-boolean-expressions`               | `packages/ui`           | `RS-packages-ui`           | 91      | 0      | 0             | 91     |
| `typescript/strict-boolean-expressions`               | `scripts`               | `RS-scripts`               | 0       | 0      | 2             | 2      |
| `typescript/strict-boolean-expressions`               | `tests`                 | `RS-tests`                 | 0       | 195    | 0             | 195    |
| `typescript/strict-boolean-expressions`               | `tooling/quality`       | `RS-tooling-quality`       | 0       | 0      | 2             | 2      |
| `typescript/strict-void-return`                       | `apps/admin`            | `RS-apps-admin`            | 51      | 0      | 0             | 51     |
| `typescript/strict-void-return`                       | `apps/donor`            | `RS-apps-donor`            | 4       | 0      | 0             | 4      |
| `typescript/strict-void-return`                       | `apps/factory-console`  | `RS-apps-factory-console`  | 1       | 2      | 0             | 3      |
| `typescript/strict-void-return`                       | `apps/missionary`       | `RS-apps-missionary`       | 10      | 0      | 0             | 10     |
| `typescript/strict-void-return`                       | `packages/api`          | `RS-packages-api`          | 2       | 0      | 0             | 2      |
| `typescript/strict-void-return`                       | `packages/auth`         | `RS-packages-auth`         | 1       | 0      | 0             | 1      |
| `typescript/strict-void-return`                       | `packages/database`     | `RS-packages-database`     | 1       | 0      | 0             | 1      |
| `typescript/strict-void-return`                       | `packages/missionary`   | `RS-packages-missionary`   | 2       | 0      | 0             | 2      |
| `typescript/strict-void-return`                       | `packages/ui`           | `RS-packages-ui`           | 31      | 0      | 0             | 31     |
| `typescript/strict-void-return`                       | `tests`                 | `RS-tests`                 | 0       | 953    | 0             | 953    |
| `typescript/switch-exhaustiveness-check`              | All eligible workspaces | `RS-typescript`            | 42      | 8      | 0             | 50     |
| `typescript/unbound-method`                           | `apps/admin`            | `RS-apps-admin`            | 31      | 0      | 0             | 31     |
| `typescript/unbound-method`                           | `apps/donor`            | `RS-apps-donor`            | 4       | 0      | 0             | 4      |
| `typescript/unbound-method`                           | `apps/factory-console`  | `RS-apps-factory-console`  | 1       | 0      | 0             | 1      |
| `typescript/unbound-method`                           | `apps/missionary`       | `RS-apps-missionary`       | 5       | 0      | 0             | 5      |
| `typescript/unbound-method`                           | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 2       | 0      | 0             | 2      |
| `typescript/unbound-method`                           | `packages/lib`          | `RS-packages-lib`          | 2       | 0      | 0             | 2      |
| `typescript/unbound-method`                           | `packages/missionary`   | `RS-packages-missionary`   | 1       | 0      | 0             | 1      |
| `typescript/unbound-method`                           | `packages/ui`           | `RS-packages-ui`           | 9       | 0      | 0             | 9      |
| `typescript/unbound-method`                           | `tests`                 | `RS-tests`                 | 0       | 79     | 0             | 79     |
| `typescript/use-unknown-in-catch-callback-variable`   | All eligible workspaces | `RS-typescript`            | 5       | 14     | 1             | 20     |
| `unicorn/catch-error-name`                            | All eligible workspaces | `RS-unicorn`               | 28      | 46     | 6             | 80     |
| `unicorn/consistent-assert`                           | `scripts`               | `RS-scripts`               | 0       | 0      | 12            | 12     |
| `unicorn/consistent-date-clone`                       | `apps/admin`            | `RS-apps-admin`            | 1       | 0      | 0             | 1      |
| `unicorn/consistent-existence-index-check`            | All eligible workspaces | `RS-unicorn`               | 5       | 36     | 13            | 54     |
| `unicorn/custom-error-definition`                     | All eligible workspaces | `RS-unicorn`               | 7       | 15     | 9             | 31     |
| `unicorn/error-message`                               | All eligible workspaces | `RS-unicorn`               | 1       | 0      | 6             | 7      |
| `unicorn/escape-case`                                 | All eligible workspaces | `RS-unicorn`               | 4       | 47     | 7             | 58     |
| `unicorn/explicit-timer-delay`                        | All eligible workspaces | `RS-unicorn`               | 3       | 1      | 0             | 4      |
| `unicorn/import-style`                                | All eligible workspaces | `RS-unicorn`               | 1       | 55     | 7             | 63     |
| `unicorn/new-for-builtins`                            | `tests`                 | `RS-tests`                 | 0       | 10     | 0             | 10     |
| `unicorn/no-array-fill-with-reference-type`           | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `unicorn/no-array-reduce`                             | All eligible workspaces | `RS-unicorn`               | 18      | 7      | 3             | 28     |
| `unicorn/no-document-cookie`                          | `packages/ui`           | `RS-packages-ui`           | 1       | 0      | 0             | 1      |
| `unicorn/no-hex-escape`                               | All eligible workspaces | `RS-unicorn`               | 0       | 6      | 11            | 17     |
| `unicorn/no-lonely-if`                                | All eligible workspaces | `RS-unicorn`               | 6       | 5      | 0             | 11     |
| `unicorn/no-negated-condition`                        | `apps/admin`            | `RS-apps-admin`            | 31      | 0      | 0             | 31     |
| `unicorn/no-negated-condition`                        | `apps/donor`            | `RS-apps-donor`            | 7       | 0      | 0             | 7      |
| `unicorn/no-negated-condition`                        | `apps/factory-console`  | `RS-apps-factory-console`  | 29      | 0      | 0             | 29     |
| `unicorn/no-negated-condition`                        | `apps/missionary`       | `RS-apps-missionary`       | 7       | 0      | 0             | 7      |
| `unicorn/no-negated-condition`                        | `packages/api`          | `RS-packages-api`          | 14      | 0      | 0             | 14     |
| `unicorn/no-negated-condition`                        | `packages/auth`         | `RS-packages-auth`         | 2       | 0      | 0             | 2      |
| `unicorn/no-negated-condition`                        | `packages/database`     | `RS-packages-database`     | 1       | 0      | 0             | 1      |
| `unicorn/no-negated-condition`                        | `packages/email`        | `RS-packages-email`        | 1       | 0      | 0             | 1      |
| `unicorn/no-negated-condition`                        | `packages/lib`          | `RS-packages-lib`          | 2       | 0      | 0             | 2      |
| `unicorn/no-negated-condition`                        | `packages/missionary`   | `RS-packages-missionary`   | 1       | 0      | 0             | 1      |
| `unicorn/no-negated-condition`                        | `packages/ui`           | `RS-packages-ui`           | 19      | 0      | 0             | 19     |
| `unicorn/no-negated-condition`                        | `scripts`               | `RS-scripts`               | 0       | 0      | 20            | 20     |
| `unicorn/no-negated-condition`                        | `tests`                 | `RS-tests`                 | 0       | 15     | 0             | 15     |
| `unicorn/no-new-array`                                | All eligible workspaces | `RS-unicorn`               | 1       | 2      | 1             | 4      |
| `unicorn/no-object-as-default-parameter`              | All eligible workspaces | `RS-unicorn`               | 1       | 13     | 2             | 16     |
| `unicorn/no-thenable`                                 | All eligible workspaces | `RS-unicorn`               | 0       | 73     | 0             | 73     |
| `unicorn/no-typeof-undefined`                         | `packages/ui`           | `RS-packages-ui`           | 2       | 0      | 0             | 2      |
| `unicorn/no-unreadable-array-destructuring`           | All eligible workspaces | `RS-unicorn`               | 1       | 1      | 2             | 4      |
| `unicorn/no-useless-collection-argument`              | All eligible workspaces | `RS-unicorn`               | 3       | 2      | 4             | 9      |
| `unicorn/no-useless-fallback-in-spread`               | All eligible workspaces | `RS-unicorn`               | 5       | 17     | 4             | 26     |
| `unicorn/no-useless-promise-resolve-reject`           | `tests`                 | `RS-tests`                 | 0       | 2      | 0             | 2      |
| `unicorn/no-useless-spread`                           | All eligible workspaces | `RS-unicorn`               | 6       | 46     | 0             | 52     |
| `unicorn/no-useless-switch-case`                      | All eligible workspaces | `RS-unicorn`               | 9       | 0      | 0             | 9      |
| `unicorn/no-useless-undefined`                        | `apps/admin`            | `RS-apps-admin`            | 2       | 0      | 0             | 2      |
| `unicorn/no-useless-undefined`                        | `apps/factory-console`  | `RS-apps-factory-console`  | 2       | 0      | 0             | 2      |
| `unicorn/no-useless-undefined`                        | `packages/api`          | `RS-packages-api`          | 17      | 2      | 0             | 19     |
| `unicorn/no-useless-undefined`                        | `packages/auth`         | `RS-packages-auth`         | 1       | 3      | 0             | 4      |
| `unicorn/no-useless-undefined`                        | `packages/database`     | `RS-packages-database`     | 1       | 0      | 0             | 1      |
| `unicorn/no-useless-undefined`                        | `packages/email`        | `RS-packages-email`        | 1       | 0      | 0             | 1      |
| `unicorn/no-useless-undefined`                        | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 3       | 0      | 0             | 3      |
| `unicorn/no-useless-undefined`                        | `packages/missionary`   | `RS-packages-missionary`   | 1       | 0      | 0             | 1      |
| `unicorn/no-useless-undefined`                        | `packages/mock-data`    | `RS-packages-mock-data`    | 1       | 0      | 0             | 1      |
| `unicorn/no-useless-undefined`                        | `packages/ui`           | `RS-packages-ui`           | 7       | 0      | 0             | 7      |
| `unicorn/no-useless-undefined`                        | `scripts`               | `RS-scripts`               | 0       | 0      | 8             | 8      |
| `unicorn/no-useless-undefined`                        | `tests`                 | `RS-tests`                 | 0       | 170    | 0             | 170    |
| `unicorn/no-zero-fractions`                           | All eligible workspaces | `RS-unicorn`               | 27      | 0      | 0             | 27     |
| `unicorn/numeric-separators-style`                    | `apps/admin`            | `RS-apps-admin`            | 4       | 0      | 0             | 4      |
| `unicorn/numeric-separators-style`                    | `apps/factory-console`  | `RS-apps-factory-console`  | 3       | 3      | 0             | 6      |
| `unicorn/numeric-separators-style`                    | `apps/missionary`       | `RS-apps-missionary`       | 2       | 0      | 0             | 2      |
| `unicorn/numeric-separators-style`                    | `packages/api`          | `RS-packages-api`          | 36      | 66     | 0             | 102    |
| `unicorn/numeric-separators-style`                    | `packages/auth`         | `RS-packages-auth`         | 0       | 1      | 0             | 1      |
| `unicorn/numeric-separators-style`                    | `packages/config`       | `RS-packages-config`       | 2       | 0      | 0             | 2      |
| `unicorn/numeric-separators-style`                    | `packages/database`     | `RS-packages-database`     | 4       | 0      | 0             | 4      |
| `unicorn/numeric-separators-style`                    | `packages/email`        | `RS-packages-email`        | 4       | 0      | 0             | 4      |
| `unicorn/numeric-separators-style`                    | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 6       | 0      | 0             | 6      |
| `unicorn/numeric-separators-style`                    | `packages/lib`          | `RS-packages-lib`          | 2       | 0      | 0             | 2      |
| `unicorn/numeric-separators-style`                    | `packages/missionary`   | `RS-packages-missionary`   | 2       | 0      | 0             | 2      |
| `unicorn/numeric-separators-style`                    | `packages/mock-data`    | `RS-packages-mock-data`    | 27      | 0      | 0             | 27     |
| `unicorn/numeric-separators-style`                    | `scripts`               | `RS-scripts`               | 0       | 0      | 23            | 23     |
| `unicorn/numeric-separators-style`                    | `tests`                 | `RS-tests`                 | 0       | 566    | 0             | 566    |
| `unicorn/prefer-add-event-listener`                   | All eligible workspaces | `RS-unicorn`               | 4       | 0      | 0             | 4      |
| `unicorn/prefer-array-find`                           | All eligible workspaces | `RS-unicorn`               | 1       | 5      | 1             | 7      |
| `unicorn/prefer-array-flat-map`                       | `tests`                 | `RS-tests`                 | 0       | 2      | 0             | 2      |
| `unicorn/prefer-array-index-of`                       | All eligible workspaces | `RS-unicorn`               | 1       | 0      | 2             | 3      |
| `unicorn/prefer-at`                                   | All eligible workspaces | `RS-unicorn`               | 17      | 2      | 2             | 21     |
| `unicorn/prefer-code-point`                           | All eligible workspaces | `RS-unicorn`               | 5       | 25     | 0             | 30     |
| `unicorn/prefer-date-now`                             | `packages/lib`          | `RS-packages-lib`          | 1       | 0      | 0             | 1      |
| `unicorn/prefer-default-parameters`                   | `packages/lib`          | `RS-packages-lib`          | 1       | 0      | 0             | 1      |
| `unicorn/prefer-dom-node-append`                      | All eligible workspaces | `RS-unicorn`               | 4       | 11     | 0             | 15     |
| `unicorn/prefer-dom-node-remove`                      | All eligible workspaces | `RS-unicorn`               | 4       | 0      | 0             | 4      |
| `unicorn/prefer-dom-node-text-content`                | All eligible workspaces | `RS-unicorn`               | 0       | 4      | 0             | 4      |
| `unicorn/prefer-event-target`                         | `tests`                 | `RS-tests`                 | 0       | 8      | 0             | 8      |
| `unicorn/prefer-import-meta-properties`               | `(root)`                | `RS-root`                  | 0       | 0      | 1             | 1      |
| `unicorn/prefer-import-meta-properties`               | `apps/admin`            | `RS-apps-admin`            | 2       | 0      | 0             | 2      |
| `unicorn/prefer-import-meta-properties`               | `apps/donor`            | `RS-apps-donor`            | 2       | 0      | 0             | 2      |
| `unicorn/prefer-import-meta-properties`               | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 1       | 0      | 0             | 1      |
| `unicorn/prefer-import-meta-properties`               | `scripts`               | `RS-scripts`               | 0       | 0      | 90            | 90     |
| `unicorn/prefer-import-meta-properties`               | `tests`                 | `RS-tests`                 | 0       | 18     | 0             | 18     |
| `unicorn/prefer-includes`                             | All eligible workspaces | `RS-unicorn`               | 1       | 0      | 1             | 2      |
| `unicorn/prefer-logical-operator-over-ternary`        | All eligible workspaces | `RS-unicorn`               | 9       | 0      | 1             | 10     |
| `unicorn/prefer-module`                               | All eligible workspaces | `RS-unicorn`               | 0       | 28     | 6             | 34     |
| `unicorn/prefer-native-coercion-functions`            | All eligible workspaces | `RS-unicorn`               | 3       | 1      | 0             | 4      |
| `unicorn/prefer-node-protocol`                        | All eligible workspaces | `RS-unicorn`               | 1       | 4      | 2             | 7      |
| `unicorn/prefer-number-properties`                    | All eligible workspaces | `RS-unicorn`               | 37      | 12     | 0             | 49     |
| `unicorn/prefer-optional-catch-binding`               | All eligible workspaces | `RS-unicorn`               | 1       | 0      | 3             | 4      |
| `unicorn/prefer-query-selector`                       | `apps/admin`            | `RS-apps-admin`            | 15      | 0      | 0             | 15     |
| `unicorn/prefer-query-selector`                       | `apps/donor`            | `RS-apps-donor`            | 2       | 0      | 0             | 2      |
| `unicorn/prefer-query-selector`                       | `apps/missionary`       | `RS-apps-missionary`       | 1       | 0      | 0             | 1      |
| `unicorn/prefer-query-selector`                       | `tests`                 | `RS-tests`                 | 0       | 104    | 0             | 104    |
| `unicorn/prefer-regexp-test`                          | `tests`                 | `RS-tests`                 | 0       | 2      | 0             | 2      |
| `unicorn/prefer-response-static-json`                 | `apps/factory-console`  | `RS-apps-factory-console`  | 0       | 1      | 0             | 1      |
| `unicorn/prefer-response-static-json`                 | `packages/graphql`      | `RS-packages-graphql`      | 1       | 0      | 0             | 1      |
| `unicorn/prefer-response-static-json`                 | `tests`                 | `RS-tests`                 | 0       | 132    | 0             | 132    |
| `unicorn/prefer-set-has`                              | All eligible workspaces | `RS-unicorn`               | 10      | 17     | 1             | 28     |
| `unicorn/prefer-single-call`                          | All eligible workspaces | `RS-unicorn`               | 5       | 4      | 34            | 43     |
| `unicorn/prefer-spread`                               | `apps/admin`            | `RS-apps-admin`            | 15      | 0      | 0             | 15     |
| `unicorn/prefer-spread`                               | `apps/donor`            | `RS-apps-donor`            | 2       | 0      | 0             | 2      |
| `unicorn/prefer-spread`                               | `apps/factory-console`  | `RS-apps-factory-console`  | 1       | 0      | 0             | 1      |
| `unicorn/prefer-spread`                               | `apps/missionary`       | `RS-apps-missionary`       | 1       | 0      | 0             | 1      |
| `unicorn/prefer-spread`                               | `packages/api`          | `RS-packages-api`          | 32      | 0      | 0             | 32     |
| `unicorn/prefer-spread`                               | `packages/database`     | `RS-packages-database`     | 3       | 0      | 0             | 3      |
| `unicorn/prefer-spread`                               | `packages/email`        | `RS-packages-email`        | 1       | 0      | 0             | 1      |
| `unicorn/prefer-spread`                               | `packages/lib`          | `RS-packages-lib`          | 2       | 0      | 0             | 2      |
| `unicorn/prefer-spread`                               | `packages/ui`           | `RS-packages-ui`           | 4       | 0      | 0             | 4      |
| `unicorn/prefer-spread`                               | `scripts`               | `RS-scripts`               | 0       | 0      | 2             | 2      |
| `unicorn/prefer-spread`                               | `tests`                 | `RS-tests`                 | 0       | 49     | 0             | 49     |
| `unicorn/prefer-string-replace-all`                   | `apps/admin`            | `RS-apps-admin`            | 47      | 0      | 0             | 47     |
| `unicorn/prefer-string-replace-all`                   | `apps/donor`            | `RS-apps-donor`            | 2       | 0      | 0             | 2      |
| `unicorn/prefer-string-replace-all`                   | `apps/factory-console`  | `RS-apps-factory-console`  | 5       | 2      | 0             | 7      |
| `unicorn/prefer-string-replace-all`                   | `apps/missionary`       | `RS-apps-missionary`       | 2       | 0      | 0             | 2      |
| `unicorn/prefer-string-replace-all`                   | `packages/api`          | `RS-packages-api`          | 78      | 2      | 0             | 80     |
| `unicorn/prefer-string-replace-all`                   | `packages/auth`         | `RS-packages-auth`         | 4       | 0      | 0             | 4      |
| `unicorn/prefer-string-replace-all`                   | `packages/database`     | `RS-packages-database`     | 3       | 0      | 0             | 3      |
| `unicorn/prefer-string-replace-all`                   | `packages/email`        | `RS-packages-email`        | 6       | 0      | 0             | 6      |
| `unicorn/prefer-string-replace-all`                   | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 2       | 0      | 0             | 2      |
| `unicorn/prefer-string-replace-all`                   | `packages/lib`          | `RS-packages-lib`          | 3       | 0      | 0             | 3      |
| `unicorn/prefer-string-replace-all`                   | `packages/ui`           | `RS-packages-ui`           | 6       | 0      | 0             | 6      |
| `unicorn/prefer-string-replace-all`                   | `scripts`               | `RS-scripts`               | 0       | 0      | 59            | 59     |
| `unicorn/prefer-string-replace-all`                   | `tests`                 | `RS-tests`                 | 0       | 209    | 0             | 209    |
| `unicorn/prefer-string-slice`                         | `apps/donor`            | `RS-apps-donor`            | 1       | 0      | 0             | 1      |
| `unicorn/prefer-string-starts-ends-with`              | All eligible workspaces | `RS-unicorn`               | 1       | 9      | 1             | 11     |
| `unicorn/prefer-structured-clone`                     | `tests`                 | `RS-tests`                 | 0       | 14     | 0             | 14     |
| `unicorn/prefer-ternary`                              | All eligible workspaces | `RS-unicorn`               | 10      | 10     | 7             | 27     |
| `unicorn/prefer-type-error`                           | All eligible workspaces | `RS-unicorn`               | 10      | 16     | 15            | 41     |
| `unicorn/relative-url-style`                          | All eligible workspaces | `RS-unicorn`               | 0       | 3      | 4             | 7      |
| `unicorn/require-array-join-separator`                | All eligible workspaces | `RS-unicorn`               | 0       | 14     | 2             | 16     |
| `unicorn/require-module-specifiers`                   | All eligible workspaces | `RS-unicorn`               | 4       | 2      | 0             | 6      |
| `unicorn/switch-case-braces`                          | `apps/admin`            | `RS-apps-admin`            | 266     | 0      | 0             | 266    |
| `unicorn/switch-case-braces`                          | `apps/donor`            | `RS-apps-donor`            | 11      | 0      | 0             | 11     |
| `unicorn/switch-case-braces`                          | `apps/factory-console`  | `RS-apps-factory-console`  | 29      | 1      | 0             | 30     |
| `unicorn/switch-case-braces`                          | `apps/missionary`       | `RS-apps-missionary`       | 44      | 0      | 0             | 44     |
| `unicorn/switch-case-braces`                          | `packages/api`          | `RS-packages-api`          | 235     | 0      | 0             | 235    |
| `unicorn/switch-case-braces`                          | `packages/database`     | `RS-packages-database`     | 72      | 0      | 0             | 72     |
| `unicorn/switch-case-braces`                          | `packages/eve-runtime`  | `RS-packages-eve-runtime`  | 20      | 0      | 0             | 20     |
| `unicorn/switch-case-braces`                          | `packages/graphql`      | `RS-packages-graphql`      | 3       | 0      | 0             | 3      |
| `unicorn/switch-case-braces`                          | `packages/lib`          | `RS-packages-lib`          | 59      | 0      | 0             | 59     |
| `unicorn/switch-case-braces`                          | `packages/missionary`   | `RS-packages-missionary`   | 15      | 0      | 0             | 15     |
| `unicorn/switch-case-braces`                          | `packages/ui`           | `RS-packages-ui`           | 82      | 0      | 0             | 82     |
| `unicorn/switch-case-braces`                          | `scripts`               | `RS-scripts`               | 0       | 0      | 17            | 17     |
| `unicorn/switch-case-braces`                          | `tests`                 | `RS-tests`                 | 0       | 81     | 0             | 81     |
| `unicorn/text-encoding-identifier-case`               | `(root)`                | `RS-root`                  | 0       | 0      | 2             | 2      |
| `unicorn/text-encoding-identifier-case`               | `apps/donor`            | `RS-apps-donor`            | 3       | 0      | 0             | 3      |
| `unicorn/text-encoding-identifier-case`               | `apps/factory-console`  | `RS-apps-factory-console`  | 3       | 6      | 0             | 9      |
| `unicorn/text-encoding-identifier-case`               | `packages/api`          | `RS-packages-api`          | 11      | 3      | 0             | 14     |
| `unicorn/text-encoding-identifier-case`               | `packages/auth`         | `RS-packages-auth`         | 0       | 2      | 0             | 2      |
| `unicorn/text-encoding-identifier-case`               | `scripts`               | `RS-scripts`               | 0       | 0      | 295           | 295    |
| `unicorn/text-encoding-identifier-case`               | `tests`                 | `RS-tests`                 | 0       | 1,595  | 0             | 1,595  |
| `unicorn/text-encoding-identifier-case`               | `tooling/eslint-config` | `RS-tooling-eslint-config` | 0       | 0      | 1             | 1      |
| `unicorn/text-encoding-identifier-case`               | `tooling/quality`       | `RS-tooling-quality`       | 0       | 0      | 1             | 1      |
| `vitest/consistent-test-it`                           | `packages/api`          | `RS-packages-api`          | 0       | 4      | 0             | 4      |
| `vitest/consistent-test-it`                           | `tests`                 | `RS-tests`                 | 0       | 1,024  | 0             | 1,024  |
| `vitest/expect-expect`                                | `packages/api`          | `RS-packages-api`          | 0       | 1      | 0             | 1      |
| `vitest/expect-expect`                                | `tests`                 | `RS-tests`                 | 0       | 135    | 0             | 135    |
| `vitest/no-alias-methods`                             | `tests`                 | `RS-tests`                 | 0       | 19     | 0             | 19     |
| `vitest/no-conditional-expect`                        | `packages/api`          | `RS-packages-api`          | 0       | 25     | 0             | 25     |
| `vitest/no-conditional-expect`                        | `tests`                 | `RS-tests`                 | 0       | 372    | 0             | 372    |
| `vitest/no-conditional-tests`                         | `tests`                 | `RS-tests`                 | 0       | 17     | 0             | 17     |
| `vitest/no-disabled-tests`                            | `tests`                 | `RS-tests`                 | 0       | 7      | 0             | 7      |
| `vitest/no-duplicate-hooks`                           | `tests`                 | `RS-tests`                 | 0       | 4      | 0             | 4      |
| `vitest/no-standalone-expect`                         | `tests`                 | `RS-tests`                 | 0       | 430    | 0             | 430    |
| `vitest/padding-around-after-all-blocks`              | `tests`                 | `RS-tests`                 | 0       | 52     | 0             | 52     |
| `vitest/padding-around-test-blocks`                   | `apps/factory-console`  | `RS-apps-factory-console`  | 0       | 5      | 0             | 5      |
| `vitest/padding-around-test-blocks`                   | `packages/api`          | `RS-packages-api`          | 0       | 27     | 0             | 27     |
| `vitest/padding-around-test-blocks`                   | `tests`                 | `RS-tests`                 | 0       | 904    | 0             | 904    |
| `vitest/prefer-called-exactly-once-with`              | `tests`                 | `RS-tests`                 | 0       | 9      | 0             | 9      |
| `vitest/prefer-called-once`                           | `packages/api`          | `RS-packages-api`          | 0       | 5      | 0             | 5      |
| `vitest/prefer-called-once`                           | `tests`                 | `RS-tests`                 | 0       | 346    | 0             | 346    |
| `vitest/prefer-called-with`                           | All eligible workspaces | `RS-vitest`                | 0       | 88     | 0             | 88     |
| `vitest/prefer-comparison-matcher`                    | `tests`                 | `RS-tests`                 | 0       | 7      | 0             | 7      |
| `vitest/prefer-each`                                  | `tests`                 | `RS-tests`                 | 0       | 71     | 0             | 71     |
| `vitest/prefer-equality-matcher`                      | `tests`                 | `RS-tests`                 | 0       | 7      | 0             | 7      |
| `vitest/prefer-expect-resolves`                       | `apps/factory-console`  | `RS-apps-factory-console`  | 0       | 10     | 0             | 10     |
| `vitest/prefer-expect-resolves`                       | `packages/api`          | `RS-packages-api`          | 0       | 23     | 0             | 23     |
| `vitest/prefer-expect-resolves`                       | `packages/auth`         | `RS-packages-auth`         | 0       | 13     | 0             | 13     |
| `vitest/prefer-expect-resolves`                       | `tests`                 | `RS-tests`                 | 0       | 1,120  | 0             | 1,120  |
| `vitest/prefer-expect-type-of`                        | All eligible workspaces | `RS-vitest`                | 0       | 32     | 0             | 32     |
| `vitest/prefer-hooks-in-order`                        | All eligible workspaces | `RS-vitest`                | 0       | 23     | 0             | 23     |
| `vitest/prefer-hooks-on-top`                          | `tests`                 | `RS-tests`                 | 0       | 11     | 0             | 11     |
| `vitest/prefer-mock-promise-shorthand`                | All eligible workspaces | `RS-vitest`                | 0       | 4      | 0             | 4      |
| `vitest/prefer-mock-return-shorthand`                 | All eligible workspaces | `RS-vitest`                | 0       | 75     | 0             | 75     |
| `vitest/prefer-spy-on`                                | `tests`                 | `RS-tests`                 | 0       | 106    | 0             | 106    |
| `vitest/prefer-to-be`                                 | All eligible workspaces | `RS-vitest`                | 0       | 35     | 0             | 35     |
| `vitest/prefer-to-contain`                            | `tests`                 | `RS-tests`                 | 0       | 3      | 0             | 3      |
| `vitest/prefer-to-have-been-called-times`             | `tests`                 | `RS-tests`                 | 0       | 8      | 0             | 8      |
| `vitest/prefer-to-have-length`                        | All eligible workspaces | `RS-vitest`                | 0       | 31     | 0             | 31     |
| `vitest/prefer-todo`                                  | `tests`                 | `RS-tests`                 | 0       | 7      | 0             | 7      |
| `vitest/require-to-throw-message`                     | `apps/factory-console`  | `RS-apps-factory-console`  | 0       | 2      | 0             | 2      |
| `vitest/require-to-throw-message`                     | `packages/api`          | `RS-packages-api`          | 0       | 22     | 0             | 22     |
| `vitest/require-to-throw-message`                     | `tests`                 | `RS-tests`                 | 0       | 106    | 0             | 106    |
| `vitest/valid-describe-callback`                      | `tests`                 | `RS-tests`                 | 0       | 1      | 0             | 1      |
| `vitest/valid-expect`                                 | `apps/factory-console`  | `RS-apps-factory-console`  | 0       | 9      | 0             | 9      |
| `vitest/valid-expect`                                 | `packages/auth`         | `RS-packages-auth`         | 0       | 1      | 0             | 1      |
| `vitest/valid-expect`                                 | `tests`                 | `RS-tests`                 | 0       | 934    | 0             | 934    |
| `vitest/warn-todo`                                    | `tests`                 | `RS-tests`                 | 0       | 4      | 0             | 4      |
