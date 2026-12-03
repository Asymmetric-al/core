# QB-1 TanStack Query ESLint bridge

The worktree initially pointed to `4684600c9`. I fetched the requested branch and detached at `08ade687c` before installing or changing files.

VR-5 passed for all seven rules. Each of 11 failing controls produced exactly one error from its assigned rule, and all 11 valid twins produced zero diagnostics. On the real tree, five workspaces passed and `packages/database` reported four object spreads under `@tanstack/query/no-rest-destructuring`. No workspace reported `@tanstack/query/no-void-query-fn`.

## Files

The patch adds these 25 files. The fixture `.txt` suffix keeps intentional failures out of the repository’s ordinary lint and compiler inputs.

- `tests/fixtures/quality/query/clean/direct-rest.tsx.txt`
- `tests/fixtures/quality/query/clean/exhaustive-deps.ts.txt`
- `tests/fixtures/quality/query/clean/imported-void.ts.txt`
- `tests/fixtures/quality/query/clean/infinite-query-property-order.ts.txt`
- `tests/fixtures/quality/query/clean/inline-void.ts.txt`
- `tests/fixtures/quality/query/clean/mutation-property-order.ts.txt`
- `tests/fixtures/quality/query/clean/no-unstable-deps.ts.txt`
- `tests/fixtures/quality/query/clean/stable-query-client.ts.txt`
- `tests/fixtures/quality/query/clean/union-undefined.ts.txt`
- `tests/fixtures/quality/query/clean/wrapped-rest.tsx.txt`
- `tests/fixtures/quality/query/clean/wrapped-void.ts.txt`
- `tests/fixtures/quality/query/fail/direct-rest.tsx.txt`
- `tests/fixtures/quality/query/fail/exhaustive-deps.ts.txt`
- `tests/fixtures/quality/query/fail/imported-void.ts.txt`
- `tests/fixtures/quality/query/fail/infinite-query-property-order.ts.txt`
- `tests/fixtures/quality/query/fail/inline-void.ts.txt`
- `tests/fixtures/quality/query/fail/mutation-property-order.ts.txt`
- `tests/fixtures/quality/query/fail/no-unstable-deps.ts.txt`
- `tests/fixtures/quality/query/fail/stable-query-client.ts.txt`
- `tests/fixtures/quality/query/fail/union-undefined.ts.txt`
- `tests/fixtures/quality/query/fail/wrapped-rest.tsx.txt`
- `tests/fixtures/quality/query/fail/wrapped-void.ts.txt`
- `tests/fixtures/quality/query/loaders.ts.txt`
- `tests/unit/scripts/quality-query-bridge.test.ts`
- `tooling/quality/eslint-query.config.mjs`

The handoff files are `council/a1/patches/qb-1.patch` and `council/a1/reports/qb-1.md` under the supplied scratchpad. The patch is 17,800 bytes with SHA-256 `33b2633b5a3609c5afbc91a2230a69fc86fdb73afa9205c4ec7b5718356efb2f`.

## Workspace results

The six workspaces below declare `@tanstack/react-query` and import it in source. The report covered 1,476 TS/TSX files, matching the tracked-file count in each workspace after excluding the generated Boneyard registries in admin, donor and missionary. I ran one ESLint process at a time on Windows and sampled its OS peak working set every 100 ms. Times and peaks below are from the final command.

| Workspace              | Manifest line | Source example                                                       | Files | Exit | Seconds | Peak MiB | Rest errors | Void errors |
| ---------------------- | ------------: | -------------------------------------------------------------------- | ----: | ---: | ------: | -------: | ----------: | ----------: |
| `apps/admin`           |            47 | `app/(app)/admin/eve/admin-memory-panel.tsx:58`                      |   747 |    0 |   94.99 |  2,218.5 |           0 |           0 |
| `apps/donor`           |            36 | `app/(dashboard)/donor-dashboard/use-donor-dashboard-bootstrap.ts:3` |   146 |    0 |   16.29 |  1,093.5 |           0 |           0 |
| `apps/factory-console` |            17 | `src/components/chat.tsx:26`                                         |    66 |    0 |   12.92 |    998.4 |           0 |           0 |
| `apps/missionary`      |            27 | `app/donors/use-donors-page-view.tsx:6`                              |   128 |    0 |   14.18 |  1,020.0 |           0 |           0 |
| `packages/database`    |            90 | `hooks/admin-contributions-infinite.ts:12`                           |    69 |    1 |    8.61 |    685.0 |           4 |           0 |
| `packages/ui`          |            83 | `components/auth/LoginScreen.tsx:11`                                 |   320 |    0 |   12.65 |  1,126.0 |           0 |           0 |

The measured command ran from each workspace.

```sh
node ../../node_modules/eslint/bin/eslint.js --config ../../tooling/quality/eslint-query.config.mjs --no-inline-config --exit-on-fatal-error --max-warnings 0 --format json "**/*.{ts,tsx}"
```

The bridge loads only the Query plugin and the TypeScript parser. `projectService: true` uses the workspace’s TypeScript program, and `tsconfigRootDir` is the workspace working directory. `--no-inline-config` keeps incumbent directives for other rules out of the bridge report (E23). `--exit-on-fatal-error` gives fatal parser errors exit 2.

### Cutover repairs

All four findings spread a tracked Query result into a new object in `packages/database/hooks/member-care.ts`.

| Line | Hook                  |
| ---: | --------------------- |
|  214 | `useCarePersonnel`    |
|  237 | `useCareActivity`     |
|  246 | `useCareProfile`      |
|  255 | `useCarePrivateNotes` |

The incumbent database config exports the shared library config at `packages/database/eslint.config.mjs:5`. Its effective config for `hooks/member-care.ts` enables zero TanStack Query rules. There are zero incumbent Query violations to classify for LC-1. The four newly enforced findings still fail the proposed gate. Repair them before enabling it, preserving each hook’s public return shape and per-consumer query observation. The patch contains no suppressions or pending-list edits.

## Controls

The launcher ran the pinned root Oxlint configuration in an isolated checkout-shaped fixture without a pending list, as in the existing lint-scope tests. The bridge ran the pinned ESLint executable from an isolated package with real workspace dependencies, a strict TS project and the proposed workspace arguments. Both commands returned 1 on their failing trees and 0 on their clean trees. The tests also assert that every file was linted.

| Rule                                    | Failing input                                                 | Passing twin                              |
| --------------------------------------- | ------------------------------------------------------------- | ----------------------------------------- |
| `query/exhaustive-deps`                 | A query function captures `id`, which is absent from its key  | Include `id` in the key                   |
| `query/no-unstable-deps`                | A callback depends on a full `useQuery` result                | Depend on the destructured `data`         |
| `query/stable-query-client`             | A hook constructs a client on each call                       | Initialize the client with `useState`     |
| `query/infinite-query-property-order`   | `getNextPageParam` precedes `queryFn`                         | Put `queryFn` first                       |
| `query/mutation-property-order`         | `onSettled` precedes `onMutate`                               | Put `onMutate` first                      |
| `@tanstack/query/no-void-query-fn`      | Imported `Promise<void>` function                             | Imported `Promise<number>` function       |
| `@tanstack/query/no-void-query-fn`      | Inline function returning `Promise.resolve()`                 | Resolve the number 1                      |
| `@tanstack/query/no-void-query-fn`      | Imported function returning `number \| undefined`             | Imported function resolving a number      |
| `@tanstack/query/no-void-query-fn`      | Imported generic wrapper returns a loader resolving to `void` | Wrap a loader resolving to a number       |
| `@tanstack/query/no-rest-destructuring` | Rest-destructure a direct `useQuery` result                   | Select `data` and `isPending` explicitly  |
| `@tanstack/query/no-rest-destructuring` | Rest-destructure the result of an imported custom hook        | Select the same two properties explicitly |

A separate setup control supplied a TS file outside any TypeScript project. The final ESLint command exited 2 with one fatal parser message stating that the file was missing from the project service.

## Commands and results

- `git fetch origin chore/AL-2728-quality-toolchain`, `git checkout --detach 08ade687c` and `git log --oneline -1` succeeded. `bun install --frozen-lockfile` exited 0 after 132.96 s with 1,976 packages installed.
- `bunx vitest run tests/unit/scripts/quality-query-bridge.test.ts` first exited 1 after 16.12 s. ESLint exited 2 for the missing bridge config. The untyped fixtures also exposed unintended readable-spacing findings, fixed in the fixtures. The first green run passed 4 tests in 12.58 s. After strengthening the typed-wrapper case, the final run passed all 4 tests in 6.84 s.
- The per-workspace ESLint command and measurements are above. An initial run omitting `--exit-on-fatal-error` reported the same file counts, exits and four findings. In table order, those initial runs took 207.48, 37.21, 34.56, 25.34, 12.76 and 22.54 s.
- `bunx prettier --check tooling/quality/eslint-query.config.mjs tests/unit/scripts/quality-query-bridge.test.ts` exited 0 for both files (0.75 s). `bunx prettier --check --parser typescript "tests/fixtures/quality/query/**/*.txt"` exited 0 for all 23 fixture files (0.92 s). Both followed focused `prettier --write` runs.
- `node node_modules/typescript/bin/tsc --ignoreConfig --noEmit --strict --noUncheckedIndexedAccess --skipLibCheck --allowImportingTsExtensions --allowJs --checkJs --target ES2022 --module ESNext --moduleResolution Bundler --types node tooling/quality/eslint-query.config.mjs tests/unit/scripts/quality-query-bridge.test.ts` exited 0 in 6.85 s with no diagnostics.
- `node node_modules/@typescript/native/lib/tsc.js --ignoreConfig --noEmit --strict --noUncheckedIndexedAccess --skipLibCheck --allowImportingTsExtensions --target ES2022 --module ESNext --moduleResolution Bundler --types node tests/unit/scripts/quality-query-bridge.test.ts` exited 0 in 1.25 s with no diagnostics.
- Classic `tsc --ignoreConfig --noEmit --skipLibCheck --strict --jsx react-jsx --target ES2022 --module ESNext --moduleResolution Bundler <materialized paths>` exited 0 in 0.94 s for 24 paths (both trees and their copies of the shared helper). An initial standalone check placed the package one directory too shallow for Bun’s relative isolated dependency links and exited 2 on unresolved imports. Matching the actual test layout, `packages/<tree>`, resolved them.
- `node scripts/verify/typescript-programs.mts --check` after staging exited 1 and reported the committed inventory stale, as expected. The timed check took 48.93 s. The index contains one new `.ts` file.
- `eslint --config ../../tooling/quality/eslint-query.config.mjs --print-config hooks/member-care.ts` from `packages/database` exited 0 in 1.59 s. It printed exactly two rules at severity 2, `typescript-eslint/parser@8.72.0`, project service enabled and the database workspace root.
- The incumbent `eslint --print-config` on the six source samples above (using `hooks/member-care.ts` in database) exited 0 six times and returned zero Query rules for each workspace (24.70 s total). An initial PowerShell reader rejected case-distinct JSON keys in the app configs. The successful check parsed ESLint’s output with Node.
- `git diff --cached --check` and `git apply --cached --reverse --check -- <qb-1.patch>` both exited 0. `git diff --cached --shortstat` reported 25 added files and 393 insertions.
- Verification ran on Windows. The repository-wide lint, typecheck, unit suite, preflight and Linux checks were outside the delegate’s verification scope. The coordinator owns Turbo integration and its verification.

## Differences from the plan

- The brief mentions an incumbent Query ESLint setup. On this base the only tracked lint-plugin registration before this patch is the PL-1 Oxlint JS registration at `oxlint.config.mts:541`. The five-rule set starts at line 374 and applies at line 600. PL-0’s parity record contains no Query rule.
- The active pending entries at `tooling/quality/pending.json:2198` and `:2203` cover `query/exhaustive-deps` globally and `query/no-unstable-deps` in database. VR-5 exercises the configured rules with pending disabled in the isolated copy. Routine enforcement still follows those entries.
- E23 sampled `packages/api` for cost. The six manifests and imports in the workspace table determine QB-1’s scope. `packages/api` has no React Query dependency or direct source import. The base implementation guide ends with section 5 at `openspec/changes/adopt-ultracite-quality-toolchain/implementation-guide.md:91` and has no A1 heading. The QB-1 row at `design.md:530`, VR-5 at `design.md:573` and the supplied brief govern this work.

## Edits for the coordinator

1. Add this entry to `scripts` in `apps/admin/package.json`, `apps/donor/package.json`, `apps/factory-console/package.json`, `apps/missionary/package.json`, `packages/database/package.json` and `packages/ui/package.json`.

```json
{
  "lint:query": "node ../../node_modules/eslint/bin/eslint.js --config ../../tooling/quality/eslint-query.config.mjs --no-inline-config --exit-on-fatal-error --max-warnings 0 \"**/*.{ts,tsx}\""
}
```

2. Add this entry to `tasks` in `turbo.json`.

```json
{
  "lint:query": {
    "cache": false
  }
}
```

3. Add this entry to `scripts` in the root `package.json`. The proposed concurrency of one matches the measured run and bounds concurrent TypeScript project memory. At LC-1, call `bun run lint:query` between the typed launcher and `lint:ui`, as specified in design L3.

```json
{
  "lint:query": "turbo run lint:query --concurrency=1"
}
```

4. After staging the integrated files, regenerate the protected program inventory with `node scripts/verify/typescript-programs.mts --write`, then run the same command with `--check`. Resolve the four database findings before activating the gate.

## Open questions

The tooling slice is complete. The coordinator still needs to assign the four product-code repairs for cutover.
