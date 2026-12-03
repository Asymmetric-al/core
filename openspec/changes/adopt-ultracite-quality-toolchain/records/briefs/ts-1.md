# Brief: TS-1 (+ GEN-1a, RB-1) — move Core's native compiler to TypeScript 7.1.0-beta

You work in your own git worktree of Asymmetric-al/core, at commit `55bf3cb9d` (branch history: TC-1 pinned tools, TC-2
anti-slop patch, TF-1, TC-3/4 lint launcher). Run `bun install --frozen-lockfile` first and **wait for every command to
finish before ending your turn** (a previous delegate ended its turn while an install ran and lost its work).

Read first: `AGENTS.md`, `docs/ai/rules/typescript-future-proofing.md`, `docs/ai/rules/testing.md`. The plan:
`SCRATCH\council\v11\design.md` (search "TS-1", "VR-7", "Compiler", "Rollback") and evidence in `SCRATCH\council\evidence-*.md`
(E1, E11, E52, E55, E58). SCRATCH = `<coordinator-scratchpad>`.

## Scope (TS-1)

1. Root `@typescript/native` alias `npm:typescript@7.0.2` → `npm:typescript@7.1.0-beta`; the 16 product workspace pins
   `typescript: 7.0.2` → `7.1.0-beta`; regenerate `bun.lock` once, then confirm `bun install --frozen-lockfile` is clean.
   Classic `typescript@6.0.3` (root) stays unchanged — it serves the API, parser and editor. Vendored manifests stay untouched.
2. The two Admin repairs: 7.1-beta reports exactly five TS2883 errors in two files
   (`apps/admin/features/support-hub/components/detail/composer/extensions/mention-suggestion.ts`,
   `apps/admin/features/support-hub/stores/support-store.ts`). Fix with explicit, type-only annotations (no `any`, no casts).
3. `"ES2023.Intl"` in the `lib` of all five `tooling/typescript-config` presets, the local overrides in `packages/auth`,
   `packages/config`, `apps/factory-console`, and `packages/eve-runtime` (no preset; give it `["ES2022", "ES2023.Intl"]`).
   Prove `packages/api` and `packages/eve-runtime` see `Intl.StringNumericLiteral`.
4. Next generated types: the three product apps add `.next/types/**/*.ts` to `include` (Factory Console already has it), and
   each app's `typecheck` runs `next typegen` before `tsc --noEmit`. E58 showed typegen needs no service variables and leaves no
   tracked drift. Show that an authored route with an incompatible export fails the public `typecheck` (scratch only, not kept).
5. Update the version verifier (`scripts/verify/typescript-toolchain.mjs`, which already checks TSRS) and its tests for the new
   pins, using an exact pre-release match; the compiler-family capability fixtures and the Principal compile-fail harness
   (fix it on Windows if it fails there); and the TypeScript rulebook/readiness guidance that names 7.0.2.
6. Search the whole repository for remaining `7.0.2` references and classify each (update, or explain why it stays).

## GEN-1a

Payload types present and absent: run Admin's Payload `generate:types` if it works without services (otherwise record why),
compile Admin with and without the generated file; confirm the import-map producer's output equals the committed file.

## RB-1

In a scratch copy (not your worktree), rehearse rolling back to 7.0.2 as one forward change (pins, alias, lockfile, verifier
expectations) that keeps the repairs and `ES2023.Intl`; confirm it typechecks. Record the steps.

## Verification you run (record command, exit code, duration)

`bun run typecheck` (all workspaces), `bun run verify:typescript-toolchain`, the verifier's tests, the compile-fail and
capability fixture tests, `bun run test:unit` for the touched areas (or the full suite if feasible), `bun run lint`,
`bunx prettier --check` on touched files, `bun run verify:workspace-contract`, `verify:bun-lock-drift`.
If any Windows-only failure also fails on base `55bf3cb9d`, note it as pre-existing rather than fixing unrelated code.

## Output

Do not commit or push. Write `SCRATCH\council\a1\patches\ts-1.patch` (`git diff` of all changes incl. bun.lock, binary-safe)
and `SCRATCH\council\a1\reports\ts-1.md` (files changed, every command with result, the 7.0.2 search classification,
GEN-1a and RB-1 results, open questions). Final message: a short summary.
