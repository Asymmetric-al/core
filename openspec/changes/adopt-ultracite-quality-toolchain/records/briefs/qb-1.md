# Brief: QB-1, the TanStack Query ESLint bridge (linter group)

Rules: `SCRATCH\council\a1\common.md` (read first). Base: `git fetch origin chore/AL-2728-quality-toolchain` and
detach at `08ade687c` (PL-0, PL-1, PL-2 included). Run `bun install --frozen-lockfile`. **Never end your turn while a
command runs.** Do not commit or push. You may not edit `package.json` files, `turbo.json`, CI or hooks: write those
edits (exact JSON) under "Edits for the coordinator".

Read: `AGENTS.md`; in `openspec/changes/adopt-ultracite-quality-toolchain/`: `design.md` L3, L10 (Query), 4.4, the
QB-1 row, VR-5; `evidence.md` E13 and E23 and what they cite; `oxlint.config.mts` (the five Query JS-plugin rules
PL-1 enabled); the incumbent Query ESLint setup (search `@tanstack/eslint-plugin-query` in `tooling/eslint-config/**`
and app configs); which workspaces use `@tanstack/react-query` (by manifest and imports).

## Build

1. `tooling/quality/eslint-query.config.mjs`: one flat config running only `@tanstack/query/no-rest-destructuring`
   and `@tanstack/query/no-void-query-fn` (typed, with the parser/project service it needs) over TS/TSX source of the
   workspace it runs in; no other rules; no general plugins beyond what the two rules require.
2. Per Query-using workspace, a `lint:query` script (proposed edit) that runs ESLint with that config over the
   workspace only, and the Turbo task `lint:query` with `cache: false` (proposed edit). Never one process over the
   repository (E23). State which workspaces get it and why.
3. VR-5 controls in `tests/unit/scripts/quality-query-bridge.test.ts` with fixtures under
   `tests/fixtures/quality/query/`: for each of the five Oxlint Query rules and each of the two bridge rules, a seeded
   failing case (including the imported-void and typed-wrapper cases for `no-void-query-fn`) and a valid twin, run
   through the public command (the launcher for the five; ESLint with the bridge config for the two, the same way
   `lint:query` will run it). Each failing case reports exactly its rule; each twin reports nothing.
4. Run the bridge over each Query workspace on the real tree and report findings by rule; incumbent-enforced
   findings go to LC-1's repair list (never pending).

## Verify (command, exit, duration)

The new test; the bridge per workspace on the real tree (time and peak memory); prettier on new files; the program
inventory `--check` (it will drift for new TS files: say so, the coordinator regenerates).

## Output

`SCRATCH\council\a1\patches\qb-1.patch` and `SCRATCH\council\a1\reports\qb-1.md` (config, workspaces, controls,
real-tree findings, commands with results, edits for the coordinator, open questions). Short final summary.
