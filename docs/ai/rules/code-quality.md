# Code Quality, Linting, Formatting, and Comments

This rulebook documents Core's unified code-quality toolchain: Ultracite
(`8.3.2`), Oxlint (`1.96.0`) with TSRS (`7.1.0-beta.tsrs7`), Oxfmt (`0.81.0`),
TypeScript (`@typescript/native@7.1.0-beta` for whole-project compilation and
`typescript@6.0.3` for compiler API, parser, and editor tooling), and the three
narrow ESLint bridges.

## Architecture and Policy Ownership

- **Single root lint policy:** `oxlint.config.mts` owns all general lint rules,
  Ultracite presets (including anti-slop), architecture import tiers
  (`no-restricted-imports`), Core JS plugins (`core/no-comments`,
  `own-api/no-direct-call`, `tenant-navigation/*`), five TanStack Query rules,
  Vitest rules, and Playwright rules. Per-workspace `eslint.config.mjs` files
  are retired and rejected by `bun run verify:eslint`.
- **Single root formatter:** `oxfmt.config.mts` (backed by
  `scripts/lib/format-options.mts` and `.prettierignore`) owns repository
  formatting.
- **Launcher and safe fixer:** `tooling/quality/lint.mts` resolves explicit
  paths (including disk case checks), pins the TSRS backend via
  `OXLINT_TSGOLINT_PATH`, and caps parallelism when `CORE_LINT_PARALLEL=1` is
  set on shared machines. `tooling/quality/fix.mts` applies safe Oxlint fixes
  followed by Oxfmt to explicit files or subdirectories (refusing broad `.` or
  repository-root targets).
- **Three narrow ESLint bridges:**
  - `bun run lint:ui` (`tooling/quality/eslint-ui.config.mjs`) — the six
    `shadcn/*` design-system rules, theme/component discovery, health probes,
    and native suppressions across `apps/{admin,donor,missionary,factory-console}`,
    `packages/ui`, and `packages/missionary`.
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
- **Pending migration scopes:** `tooling/quality/pending.json` temporarily tracks
  remaining non-parity rules during active cleanup. `bun run verify:lint-pending`
  refuses any new or widened pending scope, enforces ceilings on admitted
  one-time entries, and requires deleting any entry that reaches zero findings
  (per `design.md`, count drift inside an existing pending scope is retired
  when the scope is cleaned). A rule enforced before cutover is never pending on
  its parity paths.

## Daily Commands

| Command                                                            | Scope and behavior                                                                                                                                               |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run lint`                                                     | Authoritative uncached root gate: typed Oxlint (`lint.mts --typed`) + `lint:residual` + `lint:query` + `lint:ui`. Set `CORE_LINT_PARALLEL=1` on shared machines. |
| `bun run lint:fast -- <paths...>`                                  | Untyped Oxlint on explicit paths for rapid edit feedback.                                                                                                        |
| `bun run fix -- <paths...>`                                        | Applies Oxlint `--fix` and Oxfmt `--write` to explicit paths (refuses `.` or repo root). Always run `bun run typecheck` after auto-fixes.                        |
| `bun run format` / `bun run format:check`                          | Formats or checks formatting with Oxfmt across the repository (or explicit paths).                                                                               |
| `bun run lint:ui` / `bun run lint:query` / `bun run lint:residual` | Runs an individual ESLint bridge directly.                                                                                                                       |
| `bun run verify:lint-pending`                                      | Refuses new or widened pending scopes and requires deleting clean entries in `tooling/quality/pending.json`.                                                     |
| `bun run verify:eslint`                                            | Verifies retired `eslint.config.mjs` absence, workspace lint scripts, architecture boundary rules, directive syntax, and design-system health.                   |
| `bun run verify:comments`                                          | Runs the independent comment-count ratchet (`tooling/eslint-config/comment-baseline.json`); `core/no-comments` runs in Oxlint.                                   |
| `bun run typecheck` / `bun run typecheck:programs`                 | Independent whole-project native TypeScript compilation (`tsgo`).                                                                                                |

Workspace `lint` scripts invoke `node ../../tooling/quality/lint.mts --typed .`
so `turbo run lint --filter=<pkg>` runs typed Oxlint for that workspace
uncached (`cache: false`). Workspace `lint` scripts do not run `lint:residual`,
`lint:query`, or `lint:ui`; run root `bun run lint` for the complete gate.

## Autofix Caveats (`bun run fix`)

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
  `--`. Unused-directive errors turn on at close-out (`CL-1`) once pending
  migration scopes are empty.
- **ESLint directives:** Only the UI bridge (`lint:ui`) reads `eslint-disable`
  comments (for narrow `shadcn/*` exceptions with a `TODO(...)` or `AL-###`
  reference); `lint:query` and `lint:residual` run with `--no-inline-config` and
  Oxlint ignores `eslint-disable` comments. An `eslint-disable` or
  `eslint-enable` comment outside the six UI workspaces, or one that names a
  rule other than `shadcn/*`, is read by nothing: `core/no-comments` counts it
  as a banned comment and `bun run verify:eslint` rejects it. The vendored ReUI
  grid files keep their upstream directives.
- **Comment ban:** Write no new comments in TypeScript or JavaScript source
  (`core/no-comments` and `bun run verify:comments`). Put decisions in
  `docs/adr/`, workarounds in issues, and lint policy rationale as config data.
- **Forbidden repairs:** Never silence lint by weakening types to `any`,
  disguising assertions, adding always-true guards, evading mock detection,
  deleting negative tests, or weakening tenant, authorization, or financial
  boundaries.

## Hooks and Editor Workflow

- **Edit hook:** `scripts/agent-hooks/after-edit.mjs` formats edited files with
  Oxfmt and runs untyped Oxlint (`tooling/quality/lint.mts --format json`). It
  never applies lint fixes automatically.
- **Pre-commit hook:** `.husky/pre-commit` verifies staging discipline
  (`scripts/git/check-staged.mjs`) and runs read-only untyped Oxlint on staged
  JS/TS files plus `oxfmt --check` on staged files.
- **Editor:** Use the recommended Oxc extension in VS Code/Cursor and select the
  workspace TypeScript version (`typescript@6.0.3`). Run `bun run lint` before
  handback to cover typed Oxlint and all three bridges.
