# TS-3 report: program inventory, compiled root/scripts/tooling programs, central-test lint-context programs

Base: `4684600c9` (checked with `git log -1`), branch `t3/implement-council-brief-ts-3`. Patch:
`SCRATCH\council\a1\patches\ts-3.patch` (23 files staged by name, +2,229 / -8; `git apply --check -R` clean). Not
committed, not pushed.

## Summary

- `bun run typecheck` now runs `turbo run typecheck typecheck:programs`. The root Turbo task `//#typecheck:programs`
  compiles `tsconfig.root.json` (root `*.ts`, `*.mts`), `scripts/tsconfig.json` and `tooling/tsconfig.json`
  (`**/*.ts`, `**/*.mts`; two literal patterns, E52) with the root native 7.1.0-beta compiler. Pull-request CI gets
  one step, `bunx turbo run typecheck:programs`; push CI already runs `bun run typecheck`.
- Repairs in scripts: three errors in `scripts/shadcn/add-shadcnuikit.ts`, all type-only or behavior-preserving. The
  root needed `lib: ES2023` and no code change. The factory's Archon pack is excluded (97 errors, a factory release).
- Nine central-test lint-context programs (seven new or repurposed, plus the existing Principal and Projection). Each
  has a passing and a failing typed control through the real launcher, and both negative checks fail as they should.
- The inventory (`program-inventory.json`, 25 KB, 85 scopes) is generated and checked by
  `node scripts/verify/typescript-programs.mts --write | --check`.

## Files

Created: `tsconfig.root.json`, `scripts/tsconfig.json`, `tooling/tsconfig.json`,
`tests/unit/apps/{admin,donor,missionary}/tsconfig.json`, `tests/unit/acceptance/issue-2364/tsconfig.json`,
`tests/unit/packages/ui/tsconfig.json`, `tests/unit/cms/tsconfig.json`, `scripts/verify/typescript-programs.mts`,
`tests/unit/scripts/typescript-programs.test.ts`, `tests/unit/scripts/typescript-lint-programs.test.ts`,
`openspec/changes/adopt-ultracite-quality-toolchain/program-inventory.json`.

Changed: `package.json`, `turbo.json`, `.github/workflows/ci.yml`, `tests/tsconfig.json`,
`scripts/shadcn/add-shadcnuikit.ts`, `tests/unit/acceptance/issue-2153/ci-workflow.acceptance.test.ts`,
`tests/unit/acceptance/issue-2201/merge-group.acceptance.test.ts`, `docs/guides/typescript-6-readiness.md`,
`docs/ai/rules/typescript-future-proofing.md`, `scripts/AGENTS.md`. Nothing deleted.

## Inventory (by actual membership)

4,239 tracked or new `.ts/.tsx/.mts/.cts` files (4,236 at base plus the three new TypeScript files):

| Class              | Files | Meaning                                                                                                                            |
| ------------------ | ----- | ---------------------------------------------------------------------------------------------------------------------------------- |
| compiled           | 2,335 | in a program `bun run typecheck` compiles                                                                                          |
| compiled-elsewhere | 33    | Base UI fixture program (`test:e2e:base-ui`)                                                                                       |
| negative-fixture   | 4     | `tests/fixtures/capability-registry` (meant to fail; its test asserts the diagnostics)                                             |
| evidence           | 3     | `docs/qa/admin-workspaces-hillclimb/fixtures` program, no gate                                                                     |
| lint-context       | 1,752 | only in central-test lint-context programs                                                                                         |
| none               | 112   | managed skill copies 33, `docs/**` evidence 11, `vendor/**` 24, factory pack 8, Base UI fixtures outside that program's include 36 |

There are 31 programs: 16 workspaces, 3 root, 1 other gate, 1 negative fixture, 1 evidence program and 9
lint-context programs. The three tracked `tsconfig-strict.json` skill references are named as non-programs. The four
tracked generated sources (the three Boneyard registries and `currency-foundation.generated.ts`) are listed with
their producers, and all four are compiled. Thirteen pack files are lint-context because central tests import them;
the other eight are in no program. A file is described by its most specific scope: its own path, else the nearest
`dir/**`. A directory states a default only for a program at or above it.

## Programs and wiring

- Options of the three compiled programs: they extend `base.json`, with `types: ["node"]`,
  `lib: ["ES2023", "ES2023.Intl"]`, `noEmit`, `allowImportingTsExtensions`, no declaration or source maps, and
  `incremental: false`. `scripts/tsconfig.json` excludes `archon-factory/pack/**`. Members: root 15 (the 12 root files
  plus 3 `tests/e2e` helpers they import); scripts 16, including 11 `packages/api/src/document-cutover` and
  `packages/env` files that `assess-document-cutover.ts` imports; tooling 1.
- Turbo: `//#typecheck:programs` has `outputs: []` and default inputs. For a root task Turbo hashes the whole
  repository (the dry run listed 18,081 inputs), so the task reruns after any change, an imported workspace type
  included, and hits the cache on an unchanged tree (second run: `FULL TURBO`, 0.4 s). It has no `dependsOn`.
- Lint-context programs (the reasons are in the inventory; none is compiled as a gate, follow-up #2732):

| Program                                                                             | Base and aliases                                                                         | `tsc -p` errors today |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------- |
| `tests/tsconfig.json` (fallback, repurposed from the rich-text-editor-only include) | `library-transitional`, `allowJs`, node types; excludes the groups and existing programs | 2,316                 |
| `tests/unit/apps/admin`                                                             | Admin's tsconfig: `@/`, `@payload-config`                                                | 226                   |
| `tests/unit/apps/donor`                                                             | Donor's: `@/`                                                                            | 64                    |
| `tests/unit/apps/missionary`                                                        | Missionary's: `@/`                                                                       | 57                    |
| `tests/unit/acceptance/issue-2364`                                                  | Donor's: `@/` (E40 exception)                                                            | 1                     |
| `tests/unit/packages/ui`                                                            | UI package's: `@/`, `rootDir` set to the repository root                                 | 78                    |
| `tests/unit/cms`                                                                    | `library-transitional`, `allowJs`, `@payload-config` only (E45)                          | 77                    |
| `tests/unit/packages/api/principal` (existing, unchanged)                           | packages/api                                                                             | 1                     |
| `tests/unit/packages/api/projection` (existing, unchanged)                          | packages/api                                                                             | 0                     |

No program reports a locationless or configuration diagnostic. With `allowJs` on, the fallback rose from 1,688 to
2,316 errors: the 371 TS7016 `any` imports of `scripts/**/*.mjs` are gone, and the inferred types expose more
mismatches.

## Errors repaired

| Site                                        | Error                                                 | Repair                                                                                                                                                                                                                          |
| ------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vitest.pin-workspace-packages.mts:59-60`   | TS2550 `toSorted`, plus 2 cascading TS7006            | Config only: `lib` ES2023 (Node 24 has it)                                                                                                                                                                                      |
| `scripts/shadcn/add-shadcnuikit.ts:211-212` | 3 TS2339 (`body?.message` on the `unknown` JSON body) | `const body: unknown`, then an object, non-null, `"message" in body` and string narrowing. The result is the same for every JSON value: null, primitives, arrays, objects with or without `message`, and an inherited `message` |
| `scripts/shadcn/add-shadcnuikit.ts:277`     | TS2868 `Bun`                                          | A module-scoped `declare const Bun: { spawnSync(...): { exitCode: number } }` with a comment. It is type-only, erased and does not leak globally. The root has no `@types/bun` (see the open questions)                         |

Not repaired: the 97 pack errors (excluded; they are TS2339/TS2322 on unions inferred from the pack's `.mjs`
imports).

## Controls

- Typed controls (`typescript-lint-programs.test.ts`): one launcher run, `--typed --format json`, over a passing
  and a failing twin written into each program's directory. Each twin imports through the program's aliases into an
  annotated binding; the failing twin adds `values[0] as string`. Result: 11/11 in 9.2 s. Every failing twin reports
  `typescript(non-nullable-type-assertion-style)`, which fires only under `strictNullChecks` and
  `noUncheckedIndexedAccess`, and none reports `no-unnecessary-type-assertion` or `no-unsafe-*`. Every passing twin
  reports nothing. A structural test requires one control per lint-context program in the generator's table and that
  each control directory resolves to that program.
- Negative 1, `tests/unit/apps/donor/tsconfig.json` removed: 2 failures. The structural test fails, and the Donor
  failing twin reports `no-unnecessary-type-assertion` (non-strict) plus `no-unsafe-assignment` and `no-unsafe-call`
  (unresolved `@/`), which the passing twin reports too.
- Negative 2, the CMS `@payload-config` pointed at a missing file: the CMS control fails with `no-unsafe-*`.
- Probe without the Admin config: the same signatures (non-strict finding, unsafe-on-error-type).
- VR-7 seeds, each restored afterwards (0 diff lines): `playwright.admin.config.ts`, `scripts/verify-money-units.ts`
  and `tooling/quality/lint.mts` each failed both `bun run typecheck` (exit 2, 3-5 s) and the CI command
  `bunx turbo run typecheck:programs` (exit 2), with TS2322 at the seeded line.
- Healthy run: a brace include in `tooling/tsconfig.json` gives TS18003, exit 2; `types: ["missing-ambient-types"]`
  gives locationless TS2688, exit 2. L9 in plan v11 asks for no separate healthy-run check, and tsc's exit status
  already makes both fatal.

## Commands and results

| Command                                                                                                                                              | Exit    | Time                   | Result                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ---------------------- | ---------------------------------------------------------------------------------------------- |
| `bun install --frozen-lockfile`                                                                                                                      | 0       | 97 s                   | 1,976 packages                                                                                 |
| `tsc -p` on the 3 root programs (native)                                                                                                             | 0, 0, 0 | 0.6, 0.4, 0.35 s       | before the repairs: 3 / 101 / 0 errors                                                         |
| `bun run typecheck:programs`                                                                                                                         | 0       | 1.6 s (7 s at the end) |                                                                                                |
| `bunx turbo run typecheck:programs --force`, then again                                                                                              | 0, 0    | 1.9 s, 0.4 s           | the second run was cached                                                                      |
| `bun run typecheck -- --force --concurrency=4`                                                                                                       | 0       | 54 s                   | 17/17 tasks, 0 cached, includes `//:typecheck:programs`                                        |
| `bun run verify:typescript-toolchain`                                                                                                                | 0       | 1 s                    | `TypeScript 7.1.0-beta: 16 product workspaces; API/editor/parser 6.0.3; TSRS 7.1.0-beta.tsrs2` |
| `bun run verify:workspace-contract`                                                                                                                  | 0       | 8 s                    | contract, toolchain, PDF provenance                                                            |
| `bunx vitest run tests/unit/scripts/typescript-programs.test.ts`                                                                                     | 0       | 6.4 s                  | 13/13                                                                                          |
| `bunx vitest run tests/unit/scripts/typescript-lint-programs.test.ts`                                                                                | 0       | 9.2 s                  | 11/11                                                                                          |
| Focused run of 31 files (new tests, add-shadcnuikit, toolchain, launcher, TSRS, ci-*, vercel-ignore-build, Turbo-reading tests, 22 `ci.yml` readers) | 1       | 278 s                  | 1,362 passed, 5 failed; see below                                                              |
| Final focused run of 11 files (new tests, add-shadcnuikit, toolchain, both amended pins, docs routing and modernization, psql x2, ci-preflight)      | 0       | 22 s                   | 315 passed, 7 skipped                                                                          |
| `bunx vitest run tests/unit/docs` plus the 2 psql files                                                                                              | 1       | 244 s                  | 20/21 files; only `git-guardrails-skill` failed (below)                                        |
| One `.tsx` test per new group (7 files)                                                                                                              | 0       |                        | 84/84 (the JSX transform is unaffected)                                                        |
| `bunx prettier --check` on the 23 files                                                                                                              | 0       |                        | clean                                                                                          |
| `node scripts/verify/typescript-programs.mts --check`                                                                                                | 0       | 74 s                   | matches the tree (`--write` takes about 55-60 s)                                               |

The five failures of the 31-file run:

- `issue-2153/ci-workflow` (criterion 10 fingerprint) and `issue-2201/merge-group` (reviewed `ci.yml` prints)
  failed because of the new CI step; both pass with the base `ci.yml`. I amended them by the AL-2674 convention,
  keeping both checks: 2153 now expects `5755d087986338f6` and notes the earlier `c8bd1a2b9f625673`; 2201 gains the
  entry `AL-2728 typecheck:programs step` (`b600b9841ad919d4`). Both now pass, 60/60.
- `issue-2153/codeowners-docs` x2 also fail on the base `ci.yml` and touch no file of this change (pre-existing).
- `docs/git-guardrails-skill` "blocks push…" times out at 60 s while it spawns bash repeatedly (105-146 s on this
  Windows machine). It runs a skill hook script this change does not touch (environmental).

Why central-test transforms are unaffected: none of the nine programs reports TS1484/TS1485, so
`verbatimModuleSyntax` cannot change an import at runtime. JSX was checked in every group, and no other transform
option differs from Vite's defaults.

Not run:

- The whole `bun run test:unit`: I started it, then stopped it with no result once I read `common.md`'s rule
  against whole-suite runs on this shared machine.
- `bun run lint`.
- The CI job on GitHub (nothing pushed).
- Ubuntu.
- The VR-6 demonstrations beyond the root task's cache hit and miss.
- `oxfmt --check` (FM-1's config is not on the base).

## Differences from the plan

1. The root program is `tsconfig.root.json`, not a root `tsconfig.json`. A root `tsconfig.json` would enter
   `scripts/react-doctor-audit.mjs:33-38` (hashed audit sources) and `scripts/verify/shadcn-diff.mjs:965-972` (copied
   into the shadcn view), and tools run at the root would read it. The cost: TSRS discovers only directory-rooted
   `tsconfig.json` (E28), so typed lint gives the 12 root files an inferred program. They are still compiled by
   `typecheck`.
2. `scripts/archon-factory/pack/**` is excluded from the scripts program (L2 and L7 treat a changed pack as a new
   release; `scripts/AGENTS.md`).
3. Every lint-context program extends its owner's tsconfig. The CMS program and the fallback add `allowJs`, so that
   imported `.mjs` files keep their inferred types.
4. E41's owner-resolved `paths` for packages that do not resolve from the root (payload, zod, stripe,
   `@tanstack/react-query`, `@ui-sdk/core/testing`, and others), and for `@asym/missionary`, `@asym/mock-data` and
   `@asym/eve-runtime`, are not added. In the lint context they stay TS2307, typed `any`; this is for #2732.
5. The inventory's `--check` is not wired into CI: that would force every pull request that adds a TypeScript file
   to edit a change-directory record. Unit tests guard the lasting invariants instead: every tsconfig is classified,
   the root, scripts and tooling scopes are fully compiled, and every lint-context program has a control.

## Edits for the coordinator

The brief assigns this wiring, so the patch includes paths that `common.md` (E77) reserves for the coordinator; split
them out if you prefer. They pass together:

- `package.json`: the two scripts.
- `turbo.json`: `//#typecheck:programs`.
- `.github/workflows/ci.yml`: the pull-request step.
- `tsconfig.root.json` and `tests/tsconfig.json`.
- The two acceptance pins.
- `program-inventory.json` under `openspec/`.
- The guide, the rulebook and `scripts/AGENTS.md`.
- `scripts/shadcn/add-shadcnuikit.ts`.

Disclosure: I ran `git checkout turbo.json` once, to undo my own whole-file reformat of it before re-adding the entry
by text edit. It lost nothing else.

## Open questions

1. Is a typed-lint-invisible `tsconfig.root.json` acceptable, or should the root take a `tsconfig.json`, accepting
   the React Doctor and shadcn-diff input changes?
2. Should the root install `@types/bun` (manifest and lockfile) instead of the module-local `Bun` declaration?
3. The two acceptance pins are Acceptance-owned. The amendments follow the AL-2674 precedent and need the reviewer's
   sign-off.
4. React Doctor's audit set covers `tooling/**` (`react-doctor-audit.mjs:61`), so it now hashes
   `tooling/tsconfig.json`. Its ledger is ungated and already stale (E48). Is that acceptable?
5. The typed-control test runs TSRS over nine programs (about 9 s) inside `test:unit` and writes temporary
   `typed-control-*` directories under `tests/**`, removed after the run. Is that acceptable?
6. tasks.md 3.4 says "open the follow-up issue"; the brief says #2732 exists, so I did not touch it.
