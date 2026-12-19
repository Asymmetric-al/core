# Tasks TC-3 and TC-4 (lean): the lint launcher, a first root config, and the proof that TSRS runs

Rules for every delegate: `SCRATCH\council\a1\common.md` (read it first; `SCRATCH` is defined there).

The plan in the repository's `design.md` is being replaced by a much smaller one. **This brief is the whole
specification for your task.** Do not read `design.md` for it and do not build anything it describes beyond this
brief. Small is the goal: the launcher should be about 150 lines, not a framework.

Your worktree starts at commit `d8ecd3e46`: the tools are installed (`ultracite@8.3.0` with Core's patch applied,
`oxlint@1.94.0`, `oxfmt@0.79.0`, `tsrs@7.1.0-beta.tsrs2`) and nothing calls them. Lint is still ESLint. Check the
install after `bun install --frozen-lockfile`; `oxlint-tsgolint` must not be installed.

## Facts you need (each was observed in this repository)

- Oxlint finds its type-aware backend through the environment variable `OXLINT_TSGOLINT_PATH`. It must point at the
  `tsrs-lint` launcher of the pinned `tsrs` package (on POSIX `node_modules/.bin/tsrs-lint`; on Windows Bun's
  `node_modules/.bin/tsrs-lint.exe`), never at the native `tsrs` binary itself. `TSRS_FAST=0` selects the reference
  mode, which is the one Core uses; leaving it unset selects fast mode.
- Oxlint exits 1 both when it has findings and when a JS rule plugin crashes. With `--format json` a crash appears as
  a diagnostic whose message starts with `Error running JS plugin`.
- `extends` in an Oxlint config does not carry a preset's `env` or `ignorePatterns`: they must be spread in.
- A preset's own override block re-enables a rule that was turned off at the top level, so Core's adaptations must
  sit in a final override block.
- Oxlint silently honors an `oxlint-suppressions.json` in its working directory.
- Typed rules report nothing without `--type-aware`.
- TSRS reads only a directory's own `tsconfig.json`.
- Oxlint does not read `.prettierignore`.

## What to build

### 1. The launcher `tooling/quality/lint.mts`

`node tooling/quality/lint.mts [--typed] [--fix] [--format json] [paths...]`, run from anywhere in the repository.

- It always runs Oxlint from the repository root with the root config and `--disable-nested-config --deny-warnings`.
  With no paths it lints the repository (`.`); with paths it lints those (and adds
  `--no-error-on-unmatched-pattern`). A path outside the repository is refused (exit 2).
- `--typed` adds `--type-aware` and binds the backend: it deletes every inherited `OXLINT_TSGOLINT_*` and `TSRS_*`
  variable, then sets `OXLINT_TSGOLINT_PATH` to the pinned launcher resolved from the root `node_modules`, and
  `TSRS_FAST=0`. If that launcher does not exist, exit 2 and say so.
- `--fix` passes Oxlint's safe `--fix`. Any other writer flag (`--fix-suggestions`, `--fix-dangerously`,
  `--suppress-all`, `--prune-suppressions`) and any `-c`/`--config` argument is refused (exit 2) with one line that
  says what to run.
- If `oxlint-suppressions.json` exists at the repository root, exit 2 and name it.
- Threads: `--threads=N` and `RAYON_NUM_THREADS=N` with `N = max(1, cpus)`, or `max(1, floor(cpus / 4))` when
  `CORE_LINT_PARALLEL=1`.
- Child process with `shell: false`. Output is passed through unchanged.
- **Exit codes:** 0 clean; 1 findings; 2 a tool failure. A tool failure is: Oxlint could not start; its output
  contains `Error running JS plugin`; the config failed to load; the typed backend failed. On a tool failure print
  the original message and exit 2, whatever Oxlint's own status was. A crash must never read as findings or as a
  pass. Work out, by experiment, how each of those failures actually appears in Oxlint 1.94.0's output and status,
  and report what you observed.

### 2. A proposed first root config

Root configs belong to the coordinator, so write it to `SCRATCH\council\a1\proposed\oxlint.config.mts` (you may keep
an unstaged copy at the repository root to run your tests). It is a starting point that a later task completes:

- the Ultracite `core` Oxlint preset, with its `env` and `ignorePatterns` spread in explicitly;
- the anti-slop rules it bundles loaded from the installed (patched) package;
- `options.respectEslintDisableDirectives: false`;
- ignore patterns, each with a short reason in a comment: generated files (`apps/admin/app/(payload)/**/importMap.js`,
  `apps/admin/payload-types.ts`), local outputs (`**/public/maplibre/**`, `**/.eve/**`, `playwright-report/**`,
  `test-results/**`), managed and mirrored trees (`.agents/**`, `.claude/**`, `.cursor/**`, `.next-docs/**`,
  `docs/**`, `tests/fixtures/**`), and anything else under version control that is vendored or generated (find it and
  say what you found);
- one final override block that turns type-aware and TypeScript-only rules off for `**/*.{js,mjs,cjs,jsx}`.

Do not tune rules, add adaptations or try to reduce findings: nothing gates on this config yet.

### 3. The proof that TSRS is what runs: `tests/unit/scripts/quality-tsrs-backend.test.ts`

On a small fixture project in a temporary directory inside the repository's ignored space or under the OS temp
directory (your choice; it needs a `tsconfig.json` and one file with a violation that only a typed rule can detect,
for example an unawaited promise for `typescript/no-floating-promises`):

1. through the launcher with `--typed`, the typed finding is reported (exit 1);
2. without `--typed`, the same file reports nothing for that rule;
3. with the backend variable pointing at a file that does not exist, the typed run is a tool failure (exit 2). The
   launcher overrides inherited variables, so give the launcher a narrow, clearly named test seam for this (for
   example an optional `backendPath` argument of its exported `run` function), not an environment escape hatch;
4. with the backend path pointing at a small shim that appends a line to a record file and then starts the real
   `tsrs-lint` launcher with the same arguments and stdio, the finding is still reported and the record shows the
   call;
5. `tsrs --version` (through the pinned package) reports `7.1.0-beta.tsrs2`;
6. neither `node_modules/oxlint-tsgolint` nor `node_modules/@oxlint-tsgolint` exists.

Run checks 1 and 4 with the launcher started from the repository root, from a workspace directory, and from a
directory outside the repository (passing the fixture's path). Give every test an explicit generous timeout: this
machine is often loaded.

### 4. Launcher tests: `tests/unit/scripts/quality-lint-launcher.test.ts`

One test per exit-code and refusal rule above, each on a tiny fixture: clean (0); a finding (1); a warning-level
finding fails (1); a JS plugin that throws (2; write a three-line throwing plugin as a fixture); a config that cannot
load (2); a missing backend with `--typed` (2); a suppression file present (2); each refused flag (2); a path outside
the repository (2); `CORE_LINT_PARALLEL=1` yields the quarter thread count (assert on the computed arguments through
an exported pure function, not by counting threads).

### 5. Two checks for the existing verifier (proposal only)

`scripts/verify/typescript-toolchain.mjs` is an existing file, so do not edit it. Write a patch file
`SCRATCH\council\a1\proposed\typescript-toolchain-tsrs.patch` (make the edit, save `git diff -- <file>` and the
matching test change there, then restore both with `git restore`; that restore is allowed) that adds two checks in
the style of the file's existing checks: the installed `tsrs` version equals the root manifest's exact pin, and
`oxlint-tsgolint` is neither declared nor installed. Include their tests in the same patch.

## Checks to run

Your two test files by path, on Windows in your worktree. `bunx prettier --check` on your files. A narrow typecheck
of the launcher and tests (`bunx tsc --noEmit` with explicit flags is fine; say what you ran). One real run for
information only: `node tooling/quality/lint.mts apps/factory-console --typed` with `CORE_LINT_PARALLEL=1`; report
its exit code, duration and number of findings. Findings are expected and are not yours to fix. Do not lint the whole
repository.

## You write

- `tooling/quality/lint.mts`
- `tests/unit/scripts/quality-lint-launcher.test.ts`, `tests/unit/scripts/quality-tsrs-backend.test.ts` and their
  fixtures (under `tests/fixtures/quality/`)

Proposed for the coordinator (outside your patch): `proposed\oxlint.config.mts`,
`proposed\typescript-toolchain-tsrs.patch`. Your task ID for file names is `tc-3-4`.
