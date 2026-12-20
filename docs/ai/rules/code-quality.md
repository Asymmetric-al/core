# Code Quality, Linting, Formatting, and Comments

Core uses Ultracite `8.3.2` presets, Oxlint `1.98.0` with TSRS `7.1.0` for
typed lint, Oxfmt `0.81.0` and three narrow ESLint bridges. TSRS also runs
every type check, through `tooling/quality/typecheck.mts`. Workspaces and the
root `@typescript/native` alias pin `typescript@7.1.2`, the release TSRS
`7.1.0` ports, for Next builds, editors and the type tests. The root
`typescript@6.0.3` package supplies the compiler API, parser tooling and editor
SDK.

For lint and formatting diagnostics or policy changes, load the
[Core Ultracite skill](../skills/ultracite/SKILL.md). Use the root Bun scripts.
Stock `ultracite check` and `ultracite fix` omit Core's launcher and bridges.
Do not run `ultracite init`, `ultracite upgrade` or `ultracite fix --hook` here.

## Architecture and Policy Ownership

- **Single root lint policy:** `oxlint.config.mts` owns all general lint rules,
  combining Ultracite core and anti-slop with scoped React, Next.js and
  Vitest rules, five TanStack Query rules and Playwright. Core adds
  `no-restricted-imports` tiers, `core/no-comments`, `core-testing/no-mock-evasion`,
  `core-testing/no-test-seam`, `own-api/no-direct-call` and `tenant-navigation/*`.
  `core-testing/no-test-seam` lets only tests use the seven test seams listed
  in `tooling/quality/no-mock-evasion.mjs`, which build a stand-in auth or
  tenant reader or swap a resource for a whole async context; outside the
  test paths only the file that defines a seam may use it. The rule goes by
  a seam's name where the source spells it: an import, an export, a member
  access or a destructured key. A name built at run time (`mod[name]`,
  `Reflect.get`), a type-only position and an `export *` pass it, so review
  owns those. Keep reasons for
  adaptations, overrides and ignores in config data. The reason of an
  adaptation, an override or an omitted Landmines rule starts with the id
  it cites. `reasons.sources` in `oxlint.config.mts` condenses each cited
  design section, decision and task of the archived change
  `2026-12-19-adopt-ultracite-quality-toolchain`.
  `tests/unit/scripts/quality-policy-reasons.test.ts` fails on a `Design`,
  `Decision`, `PL-` or `TS-` id the register does not hold, on an entry no
  reason cites, and on a key that is neither one of the archived ids the
  test lists nor an `AL-###` issue; it does not look up an `AL-###` or
  `ADR-###` id that an override cites. A new adaptation cites the `AL-###`
  issue that records its decision and adds that issue to `reasons.sources`
  with what was decided and why. `bun run verify:eslint` rejects
  per-workspace `eslint.config.mjs` files. It rejects an `.eslintignore`
  file in every folder it checks, because Oxlint reads one at every level.
  It fails for each tracked JavaScript or TypeScript file that a
  `.gitignore` or the repository's `info/exclude` matches, because Oxlint
  skips that file. It rejects, in every source file it checks, a block
  comment whose first word is `eslint`, such as
  `/* eslint shadcn/no-restyle: "off" */`, because in a UI workspace the UI
  bridge would apply it as rule settings.
- **Pinned tools:** Keep Ultracite, Oxlint, Oxfmt and TSRS together at the
  versions in `package.json` and `bun.lock`. Keep the anti-slop alias crash
  patch in `tooling/quality/patches/` until an approved upstream version
  passes the alias and crash cases in `tests/unit/scripts/quality-antislop-patch.test.ts`
  unpatched. Do not install `oxlint-tsgolint`.
- **Single root formatter:** `oxfmt.config.mts` (backed by
  `scripts/lib/format-options.mts` and `.prettierignore`) owns repository
  formatting. Core sets `proseWrap: "preserve"` and `trailingComma: "all"`
  over the Ultracite preset. Package manifest sorting is on. Import and
  Tailwind class sorting are off.
- **Launcher and safe fixer:** `tooling/quality/lint.mts` resolves explicit
  paths with on-disk case checks, disables nested configs, denies warnings
  and refuses a root `oxlint-suppressions.json`. Typed runs clear inherited
  `OXLINT_TSGOLINT_*` and `TSRS_*` settings, pin `OXLINT_TSGOLINT_PATH` to
  `tsrs-lint` and set `TSRS_FAST=0`. The launcher returns 1 for findings and
  2 for tool or configuration failures. `tooling/quality/fix.mts` applies
  untyped Oxlint safe fixes followed by Oxfmt to named files or
  subdirectories. It refuses the repository root.
- **Three narrow ESLint bridges:**
  - `bun run lint:ui` (`tooling/quality/eslint-ui.config.mjs`) — the six
    `shadcn/*` design-system rules, theme/component discovery, health probes,
    and native suppressions across `apps/{admin,donor,missionary,factory-console}`,
    `packages/ui`, and `packages/missionary`. Use `bun run lint:ui <path> --raw`
    to see inherited findings behind the separate shadcn suppression ledger.
  - `bun run lint:query` (`tooling/quality/eslint-query.config.mjs`) — the two
    typed TanStack Query rules (`@tanstack/query/no-rest-destructuring`,
    `@tanstack/query/no-void-query-fn`) run per Query-using workspace with
    `--no-inline-config`.
  - `bun run lint:residual` (`tooling/quality/eslint-residual.config.mjs`) —
    `@tanstack/eslint-plugin-oracles` (`oracle/*` with `--no-inline-config`),
    the three JavaScript TypeScript-directive/alias checks
    (`@typescript-eslint/{ban-ts-comment,no-this-alias,triple-slash-reference}`),
    and the remaining React compiler/deprecation rules (`react-hooks/config`,
    `react-hooks/gating`, `react/no-deprecated`).
- **Enforcement scope** follows the root policy. Every applicable rule runs
  in its declared scope. The migration list and its count check have been
  retired. The UI bridge still checks the reviewed shadcn ledger.

## Daily Commands

| Command                                                            | Scope and behavior                                                                                                                                                                           |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run lint`                                                     | Authoritative uncached root gate: typed Oxlint (`lint.mts --typed`) + `lint:residual` + `lint:query` + `lint:ui`. Set `CORE_LINT_PARALLEL=1` on shared machines.                             |
| `bun run lint:fast -- <paths...>`                                  | Untyped Oxlint on explicit paths for rapid edit feedback.                                                                                                                                    |
| `bun run fix -- <paths...>`                                        | Applies Oxlint `--fix` and Oxfmt `--write` to explicit paths (refuses the repository root). Always run `bun run typecheck` after auto-fixes.                                                 |
| `bun run format` / `bun run format:check`                          | Formats or checks formatting with Oxfmt across the repository (or explicit paths).                                                                                                           |
| `bun run lint:ui` / `bun run lint:query` / `bun run lint:residual` | Runs an individual ESLint bridge directly.                                                                                                                                                   |
| `bun run verify:eslint`                                            | Verifies retired `eslint.config.mjs` absence, workspace lint scripts, architecture boundary rules, directive syntax, and design-system health.                                               |
| `bun run verify:comments`                                          | Runs the independent comment-count ratchet (`tooling/eslint-config/comment-baseline.json`); `core/no-comments` runs in Oxlint.                                                               |
| `bun run typecheck` / `bun run typecheck:programs`                 | `typecheck` includes workspace checks and `typecheck:programs` (root config, scripts, tooling and the Base UI fixture), all through the TSRS launcher. Central tests have lint context only. |

Workspace `lint` scripts invoke `node ../../tooling/quality/lint.mts --typed .`
so `turbo run lint --filter=<pkg>` runs typed Oxlint for that workspace
uncached (`cache: false`). In the six UI workspaces the script then runs
`node ../../tooling/eslint-config/lint.mjs`, the UI bridge scoped to that
workspace, and `bun run verify:eslint` fails when one of them leaves it out.
Workspace `lint` scripts do not run `lint:residual` or `lint:query`; run root
`bun run lint` for the complete gate. Root `bun run lint`, and the preflight
and CI lint stages that call it, run the UI bridge once through `lint:ui` and
never call a workspace `lint` script. Pre-commit runs neither.

Fast preflight and CI both run root `bun run lint`. The fast profile limits
format checks to changed files and typechecks affected workspaces. See
[CI stages](../../ci.md) for the full list and fallback behavior.

## Autofix Caveats (`bun run fix`)

The launcher checks for `vitest/prefer-expect-resolves` before applying
fixes. Oxlint 1.96 can discard a failure message while moving `await`.
For example, change `expect(await load(), message).toBe(1)` to
`await expect(load(), message).resolves.toBe(1)` by hand. If building
the message depends on the result, await the value first. The launcher
leaves the affected file or directory for manual repair and still checks
it. It can fix other targets named separately. Oxfmt still runs.

M2 qualified Oxlint safe autofixes across the full repository (`E118`). Always run
`bun run typecheck` and affected tests after `bun run fix`, and repair findings
from the rules below by hand rather than relying on autofix:

- **Excluded from M2 (autofix broke compilation or runtime behavior):**
  - `vitest/consistent-test-it` — rewrites top-level `it(...)` to `test(...)` without adding `test` to `import { ... } from "vitest"`, breaking `tsc` and throwing `ReferenceError: test is not defined` in files that import only `it`.
  - `typescript/no-unnecessary-boolean-literal-compare` — rewrites `=== false` / `!== false` to `!x` / `x` on optional or untyped database booleans, turning fail-closed checks (`undefined === false`) into fail-open truthy/falsy branches.
  - `eslint/prefer-arrow-callback` — converts `vi.fn(function () { ... })` constructor mocks into arrow functions, throwing `TypeError: ... is not a constructor` when called with `new`.
  - `unicorn/prefer-dom-node-append` — rewrites `const el = parent.appendChild(child)` to `parent.append(child)`, which returns `undefined` instead of the appended node.
  - `vitest/prefer-comparison-matcher` — rewrites string comparisons (`expect(a > b).toBe(true)`) to `toBeGreaterThan`, which throws `TypeError` for non-numeric values.
- **Reverted specific files during M2 (check `tsc` and tests after autofix):**
  - `unicorn/prefer-import-meta-properties` — replacing `dirname(fileURLToPath(import.meta.url))` with `import.meta.dirname` can leave `fileURLToPath` unused under `noUnusedLocals` (`TS6133`).
  - `unicorn/no-useless-fallback-in-spread` — removing `?? {}` in object spreads can trigger `TS2698` when the value is typed as `unknown | undefined`.
  - `vitest/prefer-expect-resolves` — rewriting `expect(await expr)` to `await expect(expr).resolves` throws `TypeError` when `expr` resolves synchronously to a non-Promise union value, and interleaves evaluation when the matcher argument contains a second `await` (racing concurrent queries on shared PostgreSQL clients).
  - `unicorn/text-encoding-identifier-case` — rewrites standalone `"UTF8"` string literals to `"utf-8"` even outside Node.js APIs (such as PostgreSQL `pg_encoding_to_char` assertions).
  - `vitest/prefer-expect-type-of` — rewriting `expect(typeof undeclaredGlobal).toBe("undefined")` to `expect(undeclaredGlobal).toBeTypeOf("undefined")` throws `ReferenceError` when the global is absent.

## Directives, Comments, and Repair Discipline

- **Oxlint directives:** `oxlint.config.mts` sets
  `respectEslintDisableDirectives: false`. `bun run verify:eslint` checks that
  every `oxlint-disable`, `oxlint-disable-next-line`, or `oxlint-disable-line`
  directive names a rule and states the invariant plus an `AL-###` issue after
  `--`. Typed lint reports an unused directive as an error. Fast lint
  leaves this check to the typed run because only that run can tell when
  a directive suppresses a type-aware finding.
- **ESLint directives:** Only the UI bridge (`lint:ui`) reads `eslint-disable`
  comments (for narrow `shadcn/*` exceptions with a `TODO(...)` or `AL-###`
  reference); `lint:query` and `lint:residual` run with `--no-inline-config` and
  Oxlint ignores `eslint-disable` comments. An `eslint-disable` or
  `eslint-enable` comment outside the six UI workspaces, or one that names a
  rule other than `shadcn/*`, is read by nothing: `core/no-comments` counts it
  as a banned comment and `bun run verify:eslint` rejects it. The vendored ReUI
  grid files keep their upstream directives.
- **Type assertions:** Core disables the anti-slop rule that demands a
  `SAFETY:` comment. Narrow the input or type the producer. A clean lint run
  cannot establish the shape of rows from an untyped database client.
- **Comment ban:** Write no new comments in TypeScript or JavaScript source
  (`core/no-comments` and `bun run verify:comments`). Put decisions in
  `docs/adr/`, workarounds in issues, and lint policy rationale as config data.
- **Forbidden repairs:** Never silence lint by weakening types to `any`,
  disguising assertions, adding always-true guards, evading mock detection,
  deleting negative tests, or weakening tenant, authorization, or financial
  boundaries.

## Hooks and Editor Workflow

- **Agent edits, native or through T3:** `scripts/agent-hooks/after-edit.mjs`
  can format eligible files with Oxfmt and report untyped Oxlint findings on
  JS/TS. It never applies lint fixes. When Oxfmt or the lint launcher is not
  installed in the checkout, it names each tool the edit needed and the files
  it did not check, and still exits 0. Re-read reformatted files. When hook
  feedback is missing, run `bun run format:check <paths>` and, for JS/TS,
  `bun run lint:fast -- <paths>`. Check the active harness and worktree
  before assuming the hook ran.
- **Codex:** In the checkout you edit, use `/hooks` to check that the
  `apply_patch` hook from `.codex/hooks.json` is listed and enabled. Review
  the command and its script before granting trust. A linked worktree can
  have an empty hook list even when the file is present.
- **Before commit:** `.husky/pre-commit` checks for partially staged files
  before and after read-only lint-staged tasks. These check staged JS/TS with
  untyped Oxlint and staged files with `oxfmt --check`. Set aside unstaged
  edits or stage the complete file. After a repair, review and stage again.
- **VS Code and Cursor:** Use the recommended Oxc extension and select the
  workspace TypeScript SDK (`typescript@6.0.3`). Format on command. Workspace
  settings disable format and automatic fixes on save. For typed lint and
  the three bridges, run `bun run lint` explicitly or via fast preflight.
