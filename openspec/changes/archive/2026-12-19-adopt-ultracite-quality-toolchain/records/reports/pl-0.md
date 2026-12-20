# PL-0 report: the ESLint parity list

**Base.** The worktree started on `4684600c9` (branch `t3/quality-toolchain-migration-1`). As the task message
directed, I ran `git fetch origin chore/AL-2728-quality-toolchain` and `git checkout --detach db72f5c92`; all work
is on `db72f5c92` (TS-3). Nothing was committed or pushed.

**Patch:** `SCRATCH\council\a1\patches\pl-0.patch`, 67 files, written with `git add -N` then `git diff --binary`.
`git apply --check -R` passes on the worktree, and the patch contains no CR bytes.

## Summary

- **71 rules are at `error`** across the 17 incumbent ESLint configs.
- **Mapping:** 60 to Oxlint, 6 to the shadcn bridge, 5 gaps (4 expected, 1 unexpected).
- **Unexpected gap (finding F1):** `react/no-deprecated` has no Oxlint 1.94.0 rule.
- **Seeds:** 59 of the 60 Oxlint-mapped rules fire on their seed, through Oxlint and through the incumbent ESLint
  rule. One seed fires in neither engine (finding F2): `react/preserve-manual-memoization`.
- **Typed rules:** no mapped Oxlint rule is type-aware, so no TSRS pass was needed. The test asserts this.
- **Not expressible:** apart from F1, no enforced rule is beyond Oxlint 1.94.0.

## Files (all new)

- `scripts/verify/eslint-parity.mts`: the generator, with `--write` and `--check`.
- `tooling/quality/eslint-parity.json`: the record, formatted through `scripts/lib/format-source.mts`. Prettier
  accepts it.
- `tests/unit/scripts/quality-eslint-parity.test.ts`: the test, 132 cases.
- `tests/fixtures/quality/eslint-parity/seeds/<plugin>/<rule>/**.txt`: 60 seed directories, 61 files. The
  `no-html-link-for-pages` seed carries a clean support page.
- `tests/fixtures/quality/eslint-parity/clean/{control.tsx,module.ts,script.js}.txt`: the clean control.

The fixtures use a `.txt` suffix, as the existing `antislop` fixtures do, so that no linter, formatter or
compiler reads them. The test copies them to a temporary directory and strips the suffix.

## How it works

### The generator

**Finding the configs and their reach.** It finds every ESLint config that a command runs today, from the
manifests rather than a hand list:

- Each workspace `lint` script, either `eslint <targets>` or `node …/tooling/eslint-config/lint.mjs <targets>`.
- The root scripts. Only `lint:ui` runs ESLint.
- The root `lint-staged` entry `{apps,packages,tooling}/**/*.{ts,tsx,js,jsx,mjs,cjs}`.

For `lint.mjs` runs it calls that runner's own exported `lintInvocation` to get the config file and the working
directory. For `eslint` runs it uses ESLint's `findConfigFile`.

**Resolving the rules.** It resolves each config with ESLint's own `calculateConfigForFile`, with the same `cwd`
and `overrideConfigFile` the command uses. In every linted directory it probes one path per file kind: the 8
extensions, each as a module and as a `.test.` file. File targets are probed as themselves.

**Writing the record.** Each rule at `error` (or `2`) is listed with its scopes per config: globs, compressed to
`<dir>/**` or `<dir>/**/*.{exts}`. It then maps the rule:

- **Oxlint:** a rule of the same name in the corresponding Oxlint plugin, read from `oxlint --rules --format json`.
  A typescript-eslint extension rule maps to Oxlint's core rule, using the rule's own `meta.docs.extendsBaseRule`.
- **Bridge:** any `shadcn/*` rule.
- **Gap:** anything else, with a reason, and `expected` set from design L5.

The record also lists the top-level paths that no ESLint command reaches.

**Failing closed.** The generator exits 2, never a silent approximation, in these cases:

- a lint command it cannot model (an option, shell syntax, or an `eslint` word it cannot parse);
- an ESLint config that fails to load;
- a workspace with an ESLint config whose `lint` script does not run ESLint;
- no ESLint command at all;
- test files and other files getting different rules in one directory.

**Check mode.** `--check` regenerates in memory and exits 1 on drift or on a missing record.

### The test

1. **The record is current.** It is byte-equal to a fresh generation.
2. **Every rule is mapped:**
   - every rule has a mapping;
   - every gap has a reason;
   - the bridged rules are exactly the six shadcn rules;
   - the expected gaps are exactly the plan's four;
   - the unexpected gaps are pinned to `["react/no-deprecated"]`, so a new one fails;
   - the seed directories equal the set of mapped Oxlint rules;
   - no mapped rule is type-aware.
3. **The command, on a synthetic repository:** write, check, drift and setup-failure behaviour (see "Controls").
4. **The seeds through Oxlint.** All seeds run in one Oxlint process: the pinned `node_modules/oxlint/bin/oxlint`
   with the launcher's flags (`--disable-nested-config --deny-warnings --format json`). Every mapped rule is on at
   `error`, every category is off, and `number_of_rules` must equal 60. Each seed directory must report exactly
   its own rule, matched by the diagnostic's rule URL, and at least once. The clean control must report nothing.
5. **The seeds through ESLint.** Each seed is linted with `lintText` under the incumbent config that enforces the
   rule, at a virtual path inside that config's scope, with the project service off. The incumbent rule must
   report. This shows that each seed is a genuine incumbent violation, not one shaped to Oxlint alone.

**Timing.**

- Test file: 10.5 to 13.6 s for 132 tests.
- The single Oxlint seed run: about 0.2 s (60 rules, 64 files, 59 findings).
- Generator: 25 s cold (the first ESLint config load is about 13 s), 5 to 6 s warm.

## Counts

### Rules at `error` per source config

| Config                                                                            |   Rules | Commands that run it                                    |
| --------------------------------------------------------------------------------- | ------: | ------------------------------------------------------- |
| `apps/admin`, `apps/donor`, `apps/factory-console`, `apps/missionary`             | 71 each | the workspace `lint` (`lint.mjs`)                       |
| `eslint.config.mjs` (root)                                                        |      34 | `bun run lint:ui`; `lint-staged`                        |
| `packages/missionary`, `packages/ui`                                              | 33 each | the workspace `lint` (`lint.mjs`)                       |
| `packages/{api,auth,config,database,email,env,eve-runtime,graphql,lib,mock-data}` | 27 each | `eslint .`, or `eslint agent evals src` for eve-runtime |
| **Union**                                                                         |  **71** |                                                         |

### Mapping

| Kind   | Count | Breakdown                                                                                                                                            |
| ------ | ----: | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Oxlint |    60 | react 26 (12 `react-hooks/*` and 14 classic `react/*`), typescript 17, eslint 8 (5 core and 3 typescript-eslint extension rules), nextjs 8, import 1 |
| Bridge |     6 | the six `shadcn/*` rules                                                                                                                             |
| Gap    |     5 | 4 expected, 1 unexpected                                                                                                                             |

The three extension rules are `@typescript-eslint/no-array-constructor`, `no-unused-expressions` and
`no-unused-vars`. Each maps to Oxlint's core rule of the same name.

### Gaps and their reasons

| Rule                   | Expected    | Reason                                                                                                                                                   |
| ---------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `react-hooks/config`   | yes         | Checks the React Compiler's configuration. Core does not run the compiler (design L5).                                                                   |
| `react-hooks/gating`   | yes         | Checks the React Compiler's gating mode. Core does not run the compiler (design L5).                                                                     |
| `react/jsx-uses-react` | yes         | Reports nothing. It only marks the JSX pragma variable as used, for `no-unused-vars`. Without it `no-unused-vars` can only gain findings.                |
| `react/jsx-uses-vars`  | yes         | Reports nothing. It only marks JSX element names as used. Oxlint's `no-unused-vars` counts JSX references itself; the clean control's `Badge` proves it. |
| `react/no-deprecated`  | **no (F1)** | No Oxlint 1.94.0 rule matches.                                                                                                                           |

The plan's "two rules that report nothing" are these two `jsx-uses-*` rules.

### Seeds

- **Fired through Oxlint:** 59 of 60, each exactly its own rule.
- **Reported by the incumbent ESLint rule:** the same 59.
- **Fired in neither engine:** `react/preserve-manual-memoization` (F2).

The React Compiler reimplementations all fire, and the incumbent agrees on the same inputs:

- `error-boundaries`, `exhaustive-deps`, `globals`, `immutability`;
- `purity`, `refs`, `rules-of-hooks`;
- `set-state-in-effect`, `set-state-in-render`, `static-components`, `use-memo`.

## Findings

### F1: `react/no-deprecated` has no Oxlint counterpart

It comes from eslint-config-next's React preset (eslint-plugin-react 7.37.5). It is at `error` in the four apps,
for every file kind except `.cjs`.

What it flags: `ReactDOM.render`, `hydrate`, `unmountComponentAtNode`, `findDOMNode`, `ReactDOM.TestUtils`,
`ReactDOMServer.renderToNodeStream`, `React.createClass` and `PropTypes`, and the non-`UNSAFE_` legacy lifecycles.

Oxlint covers part of it:

- `react/no-find-dom-node`;
- `react/no-render-return-value`, but only when the return value is used;
- `react/no-unsafe`, whose `checkAliases` option also covers the unprefixed lifecycles.

Nothing in Oxlint covers `render`/`hydrate`/`unmountComponentAtNode` calls whose result is unused, or
`renderToNodeStream`. A decision is needed. The test pins this gap so it stays visible.

### F2: `preserve-manual-memoization` reports nothing in either engine

I tried seven inputs through ESLint with only the `react-hooks` plugin:

- a dependency changed after the memoized call;
- a memoized value passed to an unknown function;
- a property-call dependency (`propA.x` for `propA.x()`);
- a dependency list that misses a used path;
- a mixed optional and non-optional chain;
- a non-array dependency list;
- a conditional use of the memoized value.

The incumbent `react-hooks/preserve-manual-memoization` (eslint-plugin-react-hooks 7.1.1, lint mode) reported
nothing on any of them. Where dependencies mismatch, only `exhaustive-deps` reports. Oxlint's port was silent too.

The seed holds the shape the incumbent's own message describes ("This dependency may be modified later"). The
test asserts that **both** engines stay silent on it, so a change in either one fails the test.

Parity cannot be shown positively for this rule. A raw ESLint run over the apps would show whether the incumbent
reports it anywhere in the real tree; I did not run one (shared machine).

### F3: `@next/next/no-html-link-for-pages` is narrower today than Oxlint

In an App Router tree the incumbent rule (`@next/eslint-plugin-next` 16.4.5) builds nested routes as `^/about$`,
but it normalizes every `href` with a trailing slash (`/about/`). So only links to `/` can ever match. Oxlint also
reports nested routes, so the cutover may surface new findings for `<a href="/…">` links. The seed uses `/`, which
both engines report.

### F4: some rules are at `error` only in one file family

- **TypeScript files only:** `no-var`, `prefer-const`, `prefer-rest-params` and `prefer-spread` (from
  typescript-eslint's `eslint-recommended` override). In JS files they are not enforced.
- **JS files only:** `@typescript-eslint/no-unused-vars` and `@typescript-eslint/no-explicit-any`.
  `tooling/eslint-config/base.mjs:107-124` lowers them to `warn` for TypeScript, and warnings do not fail ESLint
  today. `no-explicit-any` cannot fire in JS (espree cannot parse a type annotation), so in practice it enforces
  nothing today.

### F5: the root config adds `react-hooks/exhaustive-deps` everywhere it reaches

The root config, run by `lint-staged` and `lint:ui`, enforces `react-hooks/exhaustive-deps` (`eslint.config.mjs:33`)
on every package and on `tooling/eslint-config`. The packages' own CI lint does not. In the "same scope" sense
(design L5), the parity scope is the union, so `exhaustive-deps` applies to packages today at commit time.

### F6: what ESLint does not lint today

These paths are in the record's `notLinted` list:

- `tests/**` (1,824 tracked JS/TS files);
- `scripts/**` (226; the root config also ignores it);
- `docs/**`, `vendor/**`, `.agents/**`, `.claude/**`, `.cursor/**`, `.oss-scanner/**`;
- the root config files.

Also, `lint-staged` passes no `.mts` or `.cts`, so `tooling/quality/*.mts` is not linted by ESLint either. For these
paths PL-1's test and script profiles are new policy, not parity.

### F7: path-level exceptions inside a workspace are not in the record

The record's scope is rule by workspace (or lint target) by file kind, as the brief asked. Narrower overrides are
not represented, and PL-2 and LC-1 must port them from the configs:

- `react-hooks/exhaustive-deps` is off for the nine vendored ReUI data-grid files (`eslint.config.mjs:110`).
  `oxlint.config.mts` currently ignores those files entirely.
- `no-restricted-imports` is off for the motion modules (`base.mjs`) and for `apps/*/app/api/health/route.*`
  (`eslint.config.mjs:191-193`).
- `no-restricted-imports` options differ for app components and features, `packages/ui`, `app/api`, `src/cms-ui`
  and `packages/api/src/cms/public`.

The record flags which rules carry options anywhere (`options: true`): `no-restricted-imports`, `prefer-const`,
`@typescript-eslint/no-unused-expressions`, and four shadcn rules.

## Commands and results

| Command                                                                                                                                      | Exit | Result                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ---: | ---------------------------------------------------------------------------------- |
| `bun install --frozen-lockfile`                                                                                                              |    0 | 1,976 packages, 133 s                                                              |
| `node scripts/verify/eslint-parity.mts --write`                                                                                              |    0 | 25 s, cold                                                                         |
| `node scripts/verify/eslint-parity.mts --check`                                                                                              |    0 | "is current", 5 to 6 s                                                             |
| `node scripts/verify/eslint-parity.mts` (no mode)                                                                                            |    2 | usage message                                                                      |
| `bunx vitest run tests/unit/scripts/quality-eslint-parity.test.ts`                                                                           |    0 | 132 passed, 13.6 s                                                                 |
| `bunx vitest run tests/unit/scripts/quality-lint-launcher.test.ts tests/unit/scripts/quality-tsrs-backend.test.ts`                           |    0 | 47 passed, 2 skipped (pre-existing), 17.6 s                                        |
| `bunx prettier --check scripts/verify/eslint-parity.mts tests/unit/scripts/quality-eslint-parity.test.ts tooling/quality/eslint-parity.json` |    0 | all formatted                                                                      |
| `bunx tsc -p scripts/tsconfig.json` (TS 7.1.0-beta)                                                                                          |    0 | the scripts program, which now holds the new `.mts`                                |
| `bunx tsc -p tests/tsconfig.json`                                                                                                            |    2 | 2,327 pre-existing errors, none in the new files; lint-context program, not a gate |
| `node scripts/verify/typescript-programs.mts --check`                                                                                        |    1 | inventory stale because of the two new tracked TS files (coordinator edit 1)       |
| `git apply --check -R pl-0.patch`                                                                                                            |    0 |                                                                                    |

Before the generator existed, the new test failed for the right reason: it could not import the module.

**Not run:** the whole `bun run typecheck`, `bun run lint` or unit suite (shared machine, per the common rules);
Linux; CI; a raw ESLint count over the apps for F2. Prettier has no parser for the `.txt` fixtures; `lint-staged`
skips them through `--ignore-unknown`.

## Controls

**The command, on a synthetic git repository** (one workspace, `eslint .`, `no-var` on `**/*.js`, an unknown local
plugin rule on `**/*.ts`):

| Input                                                                    | Exit |
| ------------------------------------------------------------------------ | ---: |
| `--check` before any write (missing record)                              |    1 |
| `--write`                                                                |    0 |
| `--check` after the write                                                |    0 |
| `--check` after tampering with the record (`no-var` changed to `no-let`) |    1 |
| unknown argument `--fix`                                                 |    2 |
| no mode                                                                  |    2 |
| `eslint --max-warnings 0 .`                                              |    2 |
| `eslint . && echo done`                                                  |    2 |
| an ESLint config that throws while loading                               |    2 |

The generated record maps the unknown local rule as an unexpected gap, and scopes `no-var` to
`packages/sample/**/*.js`.

**Seed controls**, run by hand and then reverted:

- The purity seed made clean (`Date.now()` replaced with `0`): the Oxlint case fails ("expected 0 to be greater
  than 0"), and so does the ESLint cross-check ("expected [] to include 'react-hooks/purity'").
- The `no-var` seed given an extra `any`: fails the exactness check ("expected Set{ 'eslint/no-var', …(1) } to
  deeply equal Set{ 'eslint/no-var' }").

**Clean control:** three files (`.tsx`, `.ts`, `.js`) report nothing with all 60 rules on. `number_of_rules`
equals 60, so no category leaked.

## Differences from the plan

1. **E79's counts.** E79 sampled TypeScript files: 69 rules in apps, 25 in packages, 31 in `packages/ui`. Across all
   file kinds the counts are 71, 27 and 33. The extra two are the JS-only `@typescript-eslint/no-unused-vars` and
   `no-explicit-any` (F4).
2. **One more gap than design L5 expects:** `react/no-deprecated` (F1).
3. **The launcher was not used for the seeds.** `tooling/quality/lint.mts` always passes `--config <root>/oxlint.config.mts`
   (`lint.mts:221`), so it cannot run a single-purpose config. The seeds run through the pinned binary with the
   launcher's flags, as the brief allows.
4. **No TSRS pass.** Oxlint 1.94.0 marks none of the 60 mapped rules as type-aware.
5. **Query and Playwright.** Their ESLint plugins (`@tanstack/eslint-plugin-query`, `eslint-plugin-playwright`)
   are root devDependencies, but no ESLint config loads them today. None of their rules is enforced, so they are
   new policy (QB-1, design §4.2), not parity.

## Edits for the coordinator

1. **Refresh the program inventory** after integrating:
   `node scripts/verify/typescript-programs.mts --write`. It updates
   `openspec/changes/adopt-ultracite-quality-toolchain/program-inventory.json` for the two new tracked files:
   `scripts/verify/eslint-parity.mts` (in the scripts program) and `tests/unit/scripts/quality-eslint-parity.test.ts`
   (in the `tests/tsconfig.json` lint-context program).
2. **Root script.** Add `"verify:eslint-parity": "node scripts/verify/eslint-parity.mts --check"` to the root
   `package.json`, and run it in `ci:preflight` and the CI lint job until LC-1. It needs no network.
3. **`oxlint.config.mts` at the cutover** (PL-1, PL-2, LC-1). Enable each `oxlint`-mapped rule at `error` in its
   recorded scope:
   - **All of `apps/**`, `packages/**` and `tooling/eslint-config/**`:** the 17 `typescript/*` rules,
     `eslint/no-array-constructor`, `eslint/no-unused-expressions`, `import/no-duplicates`, `react/rules-of-hooks`,
     `react/exhaustive-deps` (F5), and `eslint/no-restricted-imports` with the §4.3 tiers.
   - **TypeScript only, if parity is kept literally:** `no-var`, `prefer-const`, `prefer-rest-params`,
     `prefer-spread`.
   - **The four apps, every file kind except `.cjs`:** the 8 `nextjs/*` rules, the 12 `react-hooks` rules, and the
     14 classic `react/*` rules.
   - **Port the F7 exceptions,** and copy the options of the rules flagged `options: true`.
4. **At LC-1, retire the generator.** It needs the incumbent ESLint configs and plugins, so it cannot run once they
   are removed. Either freeze `tooling/quality/eslint-parity.json` and keep only the Oxlint half of the test,
   rewritten to read the committed record, or delete both with the general ESLint configs. Drop the
   `verify:eslint-parity` entry in the same commit.

## Open questions

1. **F1:** accept `react/no-deprecated` as a gap with a stated reason (React 19 removed most of what it flags, and
   Oxlint's `no-find-dom-node`, `no-render-return-value` and `no-unsafe` with `checkAliases` cover part of it), or
   keep it on an ESLint bridge until a replacement exists?
2. **F2:** is pinning "both engines silent" acceptable for `preserve-manual-memoization`, or should someone run a raw
   ESLint count over the four apps first, to learn whether the incumbent reports it anywhere in the real tree?
3. **F4:** at the cutover, should the TS-only and JS-only rules keep their literal file-family scope, or become
   repository-wide? Widening them is new policy for PL-1.
4. Should the record also carry the F7 path exceptions, or does PL-2 own them entirely?
