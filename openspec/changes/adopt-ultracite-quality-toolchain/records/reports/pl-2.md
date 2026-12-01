# PL-2 report: framework scoping, the Playwright scope and the four import tiers

**Base.** The worktree began at `4684600c9`. `git fetch origin chore/AL-2728-quality-toolchain` returned head
`60de1a3e9` ("record the ESLint parity list … (PL-0)"); it has no commit titled "add the per-rule lint policy and the
pending list". So I detached at `60de1a3e9` and applied `patches/pl-1.patch` unstaged, then ran
`bun install --frozen-lockfile` (1,976 packages, 151 s). Native Windows, Node 24.22.3, `CORE_LINT_PARALLEL=1` on every
lint. Nothing was committed or pushed. I made no change to a manifest, lockfile, CI file, hook, `pending.json`, any
record or product code.

**Result.** The four tiers of design 4.3 are in `oxlint.config.mts` as nine ordered `no-restricted-imports` overrides.
Each override carries the full union of bans for its paths. Every incumbent ban, message and path exception is ported.
None is weakened, and in four places the port is stricter (listed below). On the real tree the tiers report
**0 findings**: the incumbent restrictions are already clean, and the new ones find nothing. So there is **nothing for
LC-1 from PL-2 and no pending entries to propose.** The typed lint reports the same 13 LC-1 diagnostics before and
after this change. Framework scoping needed no change to PL-1's blocks. A new test runs 41 fixtures through the real
launcher and config. It shows each tier and each framework scope failing where it should and silent on its clean twin.

**One engine difference matters (evidence for the coordinator).** Oxlint 1.94 matches a `group` pattern only at the
exact path depth. ESLint 10.13's gitignore matching also bans everything below a matched path. Without a fix, a
literal port would silently allow `motion/react/x`, `framer-motion/dom`, `@supabase/ssr/foo`, `payload/x/y`,
`@asym/api/crm/client/a/b` and `../../apps/<any>/deep/path`. I measured 46 mismatches over 61 probes and 6 option sets.
Each group now also carries its `/**` form, and a differential run then shows **0 mismatches across 4,711 specifiers**
(every import specifier in the tracked tree plus the probes) for all 6 incumbent option sets.

## Files

- Modified `oxlint.config.mts` (the brief's exception). Its hunk is relative to PL-1's version:
  - `:149` moves PL-1's `vendoredGrid` constant above the tiers, unchanged.
  - `:161-368` add the tier definitions and `importTiers`.
  - `:617` inserts `...importTiers` right after `...parityGroups.values()`. This is after the block that turns the
    parity rules off (`{ files: [source], rules: { ...adaptations, ...off(parityRules) } }`) and before the
    vendored-grid and pending blocks. Neither of those can touch this rule: it is a parity rule, the vendored block
    turns off only non-parity rules, and the pending loop refuses parity rules.
- Added `tests/unit/scripts/quality-lint-scopes.test.ts` (29 tests).
- Added 41 fixtures under `tests/fixtures/quality/lint-scopes/{fail,clean}/<repository path>.txt` (24 failing, 17
  clean; listed below). Like PL-0's seeds they end in `.txt`, so the root lint and typecheck never read them.
- Outside the worktree: this report and `patches/pl-2.patch`. No `proposed/` file is needed because there are no
  pending lines.

The patch holds exactly these 43 paths: 1 modified, 42 added. PL-1's four paths are not in it. Because
`oxlint.config.mts` is shared with PL-1, I staged by name in a **temporary index** seeded with `HEAD` + `pl-1.patch`
(tree `65626e42a`) and wrote `git diff --cached --binary 65626e42a`. The worktree's real index is untouched.
Check: a fresh index of `HEAD` + `pl-1.patch` + `pl-2.patch` gives tree `cf406a964…`, identical to the staged result.
`git apply --reverse --check` against the worktree passes. `git diff --cached --check` exits 0. The patch is
45,294 bytes, SHA-256 `a85c1b6bc1cea10030361d5e9094200202208dee33964be53caa2be414b160d2`.

## The tiers and their sources

The overrides run from widest to narrowest, mirroring the root ESLint config's order. A later setting of the rule
replaces an earlier one, so each block repeats every ban that applies to its paths. Source globs are
`**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}`.

The ban groups are ported message for message. Each `group` also gains its `/**` form.

- **crossApp:** `../../apps/*`, `../../../apps/*`, `../../../../apps/*`, and `**/apps/<app>/**` for admin, donor and
  missionary, plus factory-console (new). Source: `tooling/eslint-config/restricted-imports.mjs:9-28`.
- **motion:** `motion/react` and `framer-motion`. Source: `restricted-imports.mjs:30-36`.
- **twentyClient:** the seven `crm/client` patterns. Source: `restricted-imports.mjs:38-52`.
- **tableEngine:** the `paths` entry `@tanstack/react-table`. Source: `eslint.config.mjs:11-17`.
- **uiClients:** the pattern `@supabase/*`, and `paths` for `@asym/database/supabase/{admin,server}`. Source:
  `eslint.config.mjs:51-71`.
- **routeClients:** the patterns `@asym/database/supabase{,/*,/**}` and `@supabase/*`, and `paths` for
  `@asym/database/supabase{,/client,/server,/admin}`, `@supabase/ssr` and `@supabase/supabase-js`. Source:
  `eslint.config.mjs:136-185`.
- **publicContract:** `payload`, `payload/*`, `@payloadcms/*` and `@payloadcms/**`. Source: `eslint.config.mjs:122-130`
  and `packages/api/eslint.config.mjs:19-27`.

<!-- prettier-ignore -->
| # | Override (`oxlint.config.mts`) | Files | Bans | Incumbent source (union of configs that lint the path) |
|---|---|---|---|---|
| 1 | Tier 0 (`:314-317`) | `{apps,packages,tooling}/**` | crossApp, motion | `base.mjs:43-45` via the root config (lint-staged, `lint:ui`) and every workspace config |
| 2 | Motion modules (`:318-321`) | `packages/lib/motion.ts`, `packages/lib/motion-provider.tsx` | crossApp | `base.mjs:79-96` (incumbent: rule off) |
| 3 | Tier 1 (`:322-325`) | `apps/**` | crossApp, twentyClient, motion, tableEngine | `eslint.config.mjs:36-43` |
| 4 | Tier 2 (`:326-329`) | `apps/*/components/**`, `apps/*/features/**`, `apps/*/src/components/**`, `apps/*/src/features/**`, `packages/ui/**` | tier 1 + uiClients | `eslint.config.mjs:44-74` |
| 5 | Payload admin UI (`:330-335`) | `{apps,packages,tooling}/**/src/cms-ui/**` | crossApp, twentyClient, tableEngine | `eslint.config.mjs:75-86`; `base.mjs:97-105` |
| 6 | Table boundary (`:336-346`) | `tanstack.ts`, `types.ts`, `data-grid-engine.ts` and the 9 vendored ReUI grid files | crossApp, twentyClient, motion, uiClients | `eslint.config.mjs:87-103` |
| 7 | Public-content contract (`:347-357`) | `packages/api/src/cms/public/**` | crossApp, twentyClient, motion, publicContract | `eslint.config.mjs:113-132` ∪ `packages/api/eslint.config.mjs:7-29` |
| 8 | Tier 3 (`:358-361`) | `apps/*/app/api/**`, `apps/*/src/app/api/**` | tier 1 + routeClients | `eslint.config.mjs:133-188` |
| 9 | Health probe (`:362-367`) | `apps/*/{app,src/app}/api/health/route.*` | tier 1 | `eslint.config.mjs:189-195` (root: off) ∪ app config (crossApp + motion) |

### Exceptions ported (PL-0 F7)

- **Motion modules** (`base.mjs:87-92`): direct motion imports stay allowed in `packages/lib/motion.ts` and
  `packages/lib/motion-provider.tsx`. The bare `motion.ts` and `motion-provider.tsx` globs, under per-workspace working
  directories, match only those two files on this tree; `packages/lib/motion-presets.ts` imports only `./motion`.
- **Payload admin UI** (`base.mjs:97-105`, `eslint.config.mjs:75-86`): motion stays allowed. The cross-app, Twenty and
  table bans still apply.
- **ADR-3 table boundary** (`eslint.config.mjs:87-103`): the three boundary modules and the nine vendored grid files
  may import `@tanstack/react-table`.
- **Health route** (`eslint.config.mjs:189-195`, `data-access-boundary.md` "Approved Exceptions"): the Supabase-client
  bans of tier 3 are lifted.
- **Public-content contract**: this is a fifth, file-specific boundary. It is not one of the four tiers, but it is
  incumbent, so it is ported.

### Where the port is stricter than the incumbent (each finds 0 on the real tree)

1. **Health route keeps tiers 0 and 1.** Root ESLint turns the rule off there. The union with the app configs (CI
   lint) is crossApp + motion. I add twentyClient and tableEngine, because design 4.3 excepts the probe "from tier 3"
   only.
2. **Motion modules keep crossApp.** Both incumbent configs turn the rule off. Design tier 0 says packages never import
   apps.
3. **Table boundary files keep the UI layer's Supabase bans.** The incumbent re-declared `appRestrictedImports()`
   without the UI extras, so it also dropped the `@supabase/*` and database-client bans for these 12 files, although
   its comment covers only the engine import.
4. **New coverage in the design's terms:**
   - `**/apps/factory-console/**` in crossApp ("no cross-app imports"). Relative imports into it were already caught
     by `../../apps/*` under ESLint's descendant matching.
   - Factory Console's `src/` layout (`apps/*/src/components/**`, `apps/*/src/features/**`, `apps/*/src/app/api/**`)
     in tiers 2 and 3. `verify:data-boundary` already scans `apps/*/{app,src/app}/api/**`
     (`scripts/verify/data-boundary-check.mjs:291`).
   - Tier 0 on all of `tooling/**`. The parity record lists `tooling/eslint-config/**`; lint-staged already sent other
     `tooling/**` `.ts`/`.js` files to the root config.
   - Tiers on `*.config.mjs`, which `base.mjs:20-21` ignored.
   - The `/**` descendant forms. These restore the ESLint semantics rather than add new policy.

### Kept outside the tiers, as in the incumbent

- **Root `tests/**` and `scripts/**`.** No enforced ESLint run applies the rule there: lint-staged passes only
  `{apps,packages,tooling}/**`, and the root config ignores `scripts/**`. The tree has 746 imports from `tests/**` into
  `apps/` and all 230 `eslint-disable … no-restricted-imports` directives, every one in `tests/**`. I read design L6's
  "import boundaries stay on in tests" as "no test-profile exemption on tier paths". Test files inside `apps/**` and
  `packages/**` keep the tiers.
- **Route handlers outside `app/api/`** (auth callbacks, Payload's `(payload)/api`). `data-access-boundary.md` places
  them outside the route Supabase scope.

### What the rule covers

The probes run with the pinned binary.

| Import form                 | Oxlint 1.94  | Incumbent ESLint                           |
| --------------------------- | ------------ | ------------------------------------------ |
| Value import                | Reported     | Reported                                   |
| `import type`               | Reported     | Reported                                   |
| `export { … } from`         | Reported     | Reported                                   |
| `export * from`             | Reported     | Reported                                   |
| `export type … from`        | Reported     | Reported                                   |
| Side-effect import          | Reported     | Reported                                   |
| `import x = require()`      | Reported     | Not applicable                             |
| `import("literal")`         | Reported     | Not reported (stronger than the incumbent) |
| `require()`                 | Not reported | Not reported                               |
| Template-literal `import()` | Not reported | Not reported                               |

Like ESLint, Oxlint reports once per matching group. A cross-app relative path matching both the depth group and the
named-app group gives two diagnostics, which is why some fixture counts are 5 to 8.

## Framework scoping and the Playwright scope: PL-1 blocks unchanged

PL-1's scopes match L6 and the runners. The only edits I made to PL-1's code are the `vendoredGrid` move and the
`...importTiers` insertion described under Files; neither changes behavior. The new test pins each scope against PL-1's
config and mine.

- **Next:** `apps.map(dir => \`${dir}/${source}\`)` (`:588`) with `settings.next.rootDir` set to the four apps.
- **React JSX rules:** `{apps,packages,tests}/**/*.{tsx,jsx}` (`:571`). The non-JSX React rules cover the same areas'
  TypeScript files (`:580`).
- **Vitest:** the four include families (`:591-596`), excluding e2e. Source: `vitest.config.mts:78-85`.
- **Playwright:** specs and tests under the three roots `tests/e2e`, `tests/fixtures/base-ui-compliance/specs` and
  `apps/factory-console/tests/e2e` (`:599`). Sources: `playwright.config.ts:240`,
  `tests/fixtures/base-ui-compliance/playwright.config.ts:6`, `apps/factory-console/playwright.config.ts:38`. The
  per-app root configs share `tests/e2e`.

The only JSX outside `apps`, `packages` and `tests` is in the ignored skill mirrors.

## Fixtures and the test

`quality-lint-scopes.test.ts` copies the real `oxlint.config.mts`, launcher, pending verifier, parity record and
fixture tsconfig into an isolated directory, as PL-1's tests do. It links `node_modules` and lints each tree with
`node tooling/quality/lint.mts --format json <fixtures>`. **No pending list is copied, so the whole policy applies.** A
clean twin is therefore clean under every rule. A failing fixture must report exactly its rule, the expected number of
times, and nothing else.

The assertions:

- Every fixture belongs to a case, and every case has its fixtures.
- Every fixture is linted, not ignored (`number_of_files` equals the fixture count).
- Every tier fixture, failing and clean, has a value import, an `import type`, an `export … from` and a dynamic
  `import()` (VR-3).
- In each failing fixture, every import line is reported.
- The failing tree reports nothing outside the cases and exits 1.
- The clean tree reports nothing and exits 0.

The fixtures, with the diagnostic count each failing fixture must report:

| Case                              | Failing fixture (count)                                                                                                                      | Clean twin                                                                                                                         |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Tier 0 (packages)                 | `packages/lib/boundary.ts` (6): `motion/react`, an `apps/admin` type, `framer-motion/dom` (descendant), dynamic `apps/donor`                 | Same path: `@supabase/supabase-js`, `@tanstack/react-table` (legal outside apps and UI), `./motion`, `@asym/lib/format`            |
| Tier 0 motion modules             | `packages/lib/motion.ts` (8): four cross-app forms                                                                                           | Same path: four `motion/react` forms                                                                                               |
| Tier 1 (apps)                     | `apps/admin/lib/boundary.ts` (5): table engine, Twenty type (descendant), motion re-export, dynamic cross-app                                | Same path: `@supabase/ssr` (tier 2 does not leak), `@tanstack/react-table-devtools`, `@asym/lib/motion`, the table boundary module |
| Tier 1 Payload admin UI           | `apps/admin/src/cms-ui/boundary.ts` (5)                                                                                                      | Same path: motion forms                                                                                                            |
| Tier 2 (app components)           | `apps/donor/components/boundary.ts` (4)                                                                                                      | Same path: `@asym/database` wrappers and the browser entry                                                                         |
| Tier 2 (shared UI)                | `packages/ui/components/boundary.ts` (4)                                                                                                     | Same path                                                                                                                          |
| Tier 2 (app `src/components`)     | `apps/factory-console/src/components/boundary.ts` (4)                                                                                        | Same path                                                                                                                          |
| Tier 2 table boundary             | `packages/ui/components/shadcn/data-table/tanstack.ts` (4)                                                                                   | Same path: four engine import forms                                                                                                |
| Public-content contract           | `packages/api/src/cms/public/boundary.ts` (4), including `payload/shared/config` (descendant)                                                | Same path                                                                                                                          |
| Tier 3 (app route handlers)       | `apps/missionary/app/api/boundary/route.ts` (7)                                                                                              | Same path: `next/server` and `@asym/api` re-exports                                                                                |
| Tier 3 (app `src` route handlers) | `apps/factory-console/src/app/api/boundary/route.ts` (8)                                                                                     | Same path                                                                                                                          |
| Tier 3 health probe               | `apps/admin/app/api/health/route.ts` (4): tier 1 bans                                                                                        | Same path: four Supabase client forms                                                                                              |
| Outside every tier                | —                                                                                                                                            | `tests/support/boundary.ts`: app and motion imports                                                                                |
| Next, in each of the four apps    | `apps/{admin,donor,missionary}/lib/next-scope.ts`, `apps/factory-console/src/lib/next-scope.ts` (1 each, `nextjs/no-assign-module-variable`) | The same source at `packages/lib/next-scope.ts`                                                                                    |
| React JSX                         | `packages/ui/components/react-scope.tsx` (1, `jsx-a11y/alt-text`)                                                                            | The same source at `scripts/react-scope.tsx`                                                                                       |
| Vitest, four families             | `tests/unit`, `packages/api/tests/unit`, `packages/auth/src`, `apps/factory-console/tests` (1 each, `vitest/no-identical-title`)             | The same source at `tests/integration/vitest-scope.test.ts`                                                                        |
| Playwright, three roots           | `tests/e2e`, `tests/fixtures/base-ui-compliance/specs`, `apps/factory-console/tests/e2e` (1 each, `playwright/no-wait-for-timeout`)          | The same source at `tests/integration/playwright-scope.spec.ts`                                                                    |

## New findings and proposed pending lines

None. On the real tree the tiers report 0 diagnostics, both with pending applied and in the all-policy audit (counts
below). I confirmed the zero independently with `git grep` for each ban over its scope: motion, the table engine, the
UI and route Supabase imports, Twenty, Payload, and app-path specifiers. Every search returned nothing. Control
searches do find the permitted imports:

- 746 imports from `tests/**` into apps;
- 5 motion importers, all in the excepted files;
- table-engine importers only in the boundary files and `packages/database`, which tier 0 does not ban, as in the
  incumbent.

**Incumbent restrictions: clean, nothing for LC-1. New restrictions: no findings, no pending entries.** I did not edit
`pending.json`. `node scripts/verify/lint-pending.mts` passes on this tree, which is the tree "with the proposed
entries applied", since there are none.

## Commands and results

| Command                                                                                                                                                                                | Exit  | Duration     | Result                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun install --frozen-lockfile`                                                                                                                                                        | 0     | 151 s        | 1,976 packages                                                                                                                                                        |
| Typed lint, **before** (`CORE_LINT_PARALLEL=1 node tooling/quality/lint.mts --typed --format json`, PL-1 config)                                                                       | 1     | not captured | 4,352 files, **13** diagnostics (PL-1's LC-1 set), 0 `no-restricted-imports`                                                                                          |
| Typed lint, **after** (same command, final config)                                                                                                                                     | 1     | 11.2 s       | 4,353 files (+1, the new test), **13** diagnostics, 0 `no-restricted-imports`                                                                                         |
| Typed audit, after (`CORE_LINT_AUDIT_PENDING=1`, same command)                                                                                                                         | 1     | 15.2 s       | 93,882 diagnostics, 301 rules, 0 `no-restricted-imports` (see the note after this table)                                                                              |
| Red: `bunx vitest run --maxWorkers=1 tests/unit/scripts/quality-lint-scopes.test.ts` with PL-1's `oxlint.config.mts` temporarily in place (mine restored and byte-compared afterwards) | 1     | 5.5 s        | 12 failed / 17 passed (29). Every tier case got `[]` against 4 to 8 expected; the framework and clean cases passed                                                    |
| Green: the same command with the final config                                                                                                                                          | 0     | 5.5-5.9 s    | 29 passed                                                                                                                                                             |
| `bunx vitest run --maxWorkers=1` on the new test plus PL-1's pending, launcher, TSRS backend and parity suites                                                                         | 0     | 60.7 s       | 5 files, **228 passed, 2 skipped**. The skips are the launcher suite's conditional Windows symlink and permission cases (`quality-lint-launcher.test.ts:296,330,371`) |
| `node scripts/verify/lint-pending.mts` (default base `origin/develop`)                                                                                                                 | 0     | 18.2 s       | `833 pending scopes verified against typed lint`                                                                                                                      |
| `bunx prettier --check oxlint.config.mts tests/unit/scripts/quality-lint-scopes.test.ts`                                                                                               | 0     | 0.5 s        | clean                                                                                                                                                                 |
| `bunx tsc -p tooling/tsconfig.json`                                                                                                                                                    | 0     | 0.6 s        | —                                                                                                                                                                     |
| `bunx tsc -p scripts/tsconfig.json`                                                                                                                                                    | 0     | 0.7 s        | —                                                                                                                                                                     |
| `bunx tsc -p tsconfig.root.json` (the program that includes `oxlint.config.mts`)                                                                                                       | 0     | 0.6 s        | —                                                                                                                                                                     |
| The new test under `tests/tsconfig.json` options (scratch tsconfig with `extends` and `files: [the test]`, `typeRoots` pointed at the repo)                                            | 0     | 0.5 s        | —                                                                                                                                                                     |
| All-policy typed audit of my files                                                                                                                                                     | 1 / 0 | —            | `oxlint.config.mts`: 38 diagnostics (PL-1's version: 39), so my section adds none. The new test: **0**                                                                |
| ESLint `Linter` vs Oxlint differential, 6 incumbent option sets                                                                                                                        | —     | —            | Plain port: 46 mismatches over 61 probes, all descendants ESLint bans and Oxlint misses. With `/**`: **0 over 4,711 specifiers**                                      |

The audit total is PL-1's 93,883 less one spacing finding in the config, which moving `vendoredGrid` removed (the
config's audit goes from 39 to 38).

**Not run:** the whole unit suite, the repo-wide lint, typecheck and format gates, `ci:preflight`,
`node scripts/verify/typescript-programs.mts --check` (it will show the new test as inventory drift; see the edits
below), the verifier's `--base origin/chore/AL-2728-quality-toolchain` variant, a full-tree incumbent ESLint run (the
differential and `git grep` stand in for it), and Linux.

## Controls

- **Red, then green:** with PL-1's config, all 12 tier cases fail for the right reason. The import rule is off, so
  each case gets `[]` where 4 to 8 `eslint/no-restricted-imports` diagnostics are expected. With PL-2's config all 29
  tests pass.
- **Negative fixtures:**
  - Each of the 12 tier fixtures reports only `eslint/no-restricted-imports`, on every one of its four import lines:
    value, type, re-export and dynamic.
  - Each framework fixture reports exactly one diagnostic of its rule: `nextjs/no-assign-module-variable` in all four
    apps, `jsx-a11y/alt-text`, `vitest/no-identical-title` in all four families, and `playwright/no-wait-for-timeout`
    in all three roots.
  - The same framework source outside its scope reports nothing under the full policy.
- **Descendant gap:** without the `/**` forms, `framer-motion/dom` (tier 0 fixture line 4) and
  `@supabase/ssr/dist/module` (tier 2 fixture line 10) are not reported (differential run).

## Differences from the plan

- **Design 4.3** lists tier 0 as "`motion/react` only in `packages/lib/motion*`". The repository also allows it in
  Payload's admin UI (`base.mjs:97-105`, `eslint.config.mjs:75-86`), so that exception is ported. The motion-module
  exception is the two exact files, not the `motion*` glob.
- **The public-content contract ban** on Payload in `packages/api/src/cms/public/**` is incumbent but not among the four
  tiers. It is ported as its own override.
- **packages/ui** gets the tier 1 bans as well as tier 2, as in the incumbent (`eslint.config.mjs:44-74` uses
  `appRestrictedImports`).
- **Design 4.3 says "route handlers"; the incumbent glob covers only `apps/*/app/api/**`.** I added
  `apps/*/src/app/api/**` and left other `route.ts` files outside, per `data-access-boundary.md`.
- **L6, "import boundaries stay on in tests":** implemented as no test exemption inside tier paths. Root `tests/**` is
  not tiered (see "Kept outside the tiers").
- **The pattern semantics differ between the engines** (the `/**` finding above). The plan assumed a literal port
  would be equivalent.
- **PL-0 F7** gave the health route as rule-off. The union with the app configs is in fact crossApp + motion
  (`apps/*/eslint.config.mjs` → `base.mjs:45` with no health exception).

## Edits for the coordinator

1. **Apply order:** PL-0 (committed at `60de1a3e9`), then `patches/pl-1.patch`, then `patches/pl-2.patch`.
   `pl-2.patch`'s `oxlint.config.mts` hunk is against PL-1's version.
2. **Program inventory:** one new tracked TypeScript file, `tests/unit/scripts/quality-lint-scopes.test.ts`, in the
   `tests/tsconfig.json` lint-context program. After integrating, run
   `node scripts/verify/typescript-programs.mts --write`, then `--check`.
3. **`evidence.md`:** record the two measured facts as new E-numbers, and cite them from design 4.3 and VR-3.
   - Oxlint 1.94's `no-restricted-imports` `group` does not ban descendants the way ESLint 10.13 does: 46 of 61 probes
     mismatch, and with `/**` 0 of 4,711.
   - Oxlint reports literal `import()` while ESLint does not; neither reports `require()` or a template-literal
     `import()`.
4. **`design.md` 4.3** should name, as ported:
   - the Payload admin UI motion exception;
   - the public-content contract boundary;
   - Factory Console's `src/` paths;
   - health route = tiers 0 and 1;
   - table boundary files keep the Supabase bans;
   - motion modules keep the cross-app ban;
   - root `tests/**` and `scripts/**` are outside the tiers.

   Mark PL-2 verified in `tasks.md` with your rerun.

5. **For LC-1, outside PL-2's paths:**
   - Port or retire the ESLint-based boundary checks:
     - `packages/api/tests/verify-cms-public-boundary.mjs` (runs ESLint `lintText` and filters
       `no-restricted-imports`, `:58-73`; script `verify:cms-public-boundary` at `packages/api/package.json:193`);
     - `packages/api/tests/unit/cms-public-boundary.test.ts`;
     - the wiring markers in `scripts/verify-eslint-config.mjs:279`.
   - Update the references in `tooling/eslint-config/README.md`, `packages/api/src/cms/public/README.md:27` and
     `packages/database/supabase/index.ts:5`.
   - The 230 `eslint-disable-next-line no-restricted-imports` directives (121 files, all under `tests/**`) cover paths
     outside the Oxlint tiers. Delete them rather than convert them, or they become unused `oxlint-disable`
     directives.
   - Once `lint` runs the launcher, update `docs/guides/architecture/data-access-boundary.md` "Enforcement": the
     UI-layer, route and Twenty bans become CI-enforcing instead of an editor aid.
6. **No `pending.json` change and no LC-1 repair list from PL-2.**

## Open questions

1. **Owner:** keep root `tests/**` outside the tiers (current), or apply tier 0 there? Its 746 imports of app code are
   deliberate: unit tests and browser fixtures mount real app surfaces.
2. Accept the four stricter-than-incumbent narrowings (health route, motion modules, table boundary files, the new
   Factory Console and `tooling/**` coverage)? All are at 0 findings.
3. Should `require()` of a banned module be covered? Neither engine's rule does it. It would need a separate rule or
   verifier, and no tracked file needs it today.
