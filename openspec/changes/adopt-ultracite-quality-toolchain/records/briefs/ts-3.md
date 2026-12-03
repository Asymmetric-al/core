# Brief: TS-3 — compiled programs for root config, scripts and tooling; lint-context programs for central tests

Worktree: Asymmetric-al/core at `4684600c9` (branch chore/AL-2728-quality-toolchain: plan v11, inactive tools, TS-1 on
TypeScript 7.1.0-beta). Run `bun install --frozen-lockfile` first; **never end your turn while a command runs**. Do not commit
or push.
Read `AGENTS.md`, `docs/ai/rules/typescript-future-proofing.md`, and in `openspec/changes/adopt-ultracite-quality-toolchain/`:
`design.md` L9 (Compiled programs), VR-7, section 6 task TS-3, the evidence on programs (E40, E41, E45, E52, E55 in
`evidence.md`). Follow-up issue #2732 owns the central-test compile gate; do not fix central-test type errors here.

## Scope (TS-3)

1. Inventory every authored TypeScript scope by actual program membership (`tsc --listFilesOnly` per program): which tracked
   `.ts/.tsx/.mts` files belong to which program, and which belong to none. Write it as a small generated, checked JSON or
   markdown in the change directory (follow L9).
2. Compiled programs for the root config files, `scripts/**` and `tooling/**` (`.ts` and `.mts`; two literal include
   patterns, no brace patterns, E52; `allowImportingTsExtensions` + `noEmit` where needed), wired into `bun run typecheck` and
   CI exactly as L9 says. Repair the type errors they expose in scripts/tooling with type-only or minimal, behavior-preserving
   changes (no `any`, no casts without reason); if a repair would change behavior, stop and report it.
3. Strict lint-context programs for the central test groups per L9 (for typed lint only, not in `typecheck`), each with a
   failing and a passing typed control and a recorded reason.
4. A "healthy run" check per L9 if it says so (locationless diagnostics/TS18003 fatal).

## Verify (record command, exit, duration)

`bun run typecheck` (all, uncached), the new programs' own runs, the controls, `bun run verify:typescript-toolchain`,
focused tests for touched scripts, `bunx prettier --check` on touched files, `bun run test:unit` for touched areas.

## Output

`SCRATCH\council\a1\patches\ts-3.patch` and `SCRATCH\council\a1\reports\ts-3.md` (inventory summary with counts, programs,
the errors repaired and how, controls, commands with results, open questions). SCRATCH =
`<coordinator-scratchpad>`. Short final summary.
