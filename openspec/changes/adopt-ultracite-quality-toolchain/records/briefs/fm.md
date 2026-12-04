# Brief: formatter preparation — FM-1, FM-2, FM-3, GEN-1b (no cutover)

Worktree: Asymmetric-al/core at `4684600c9` (branch chore/AL-2728-quality-toolchain: plan v11, the inactive tools, TS-1).
Run `bun install --frozen-lockfile` first; **never end your turn while a command runs**. Do not commit or push.
Read `AGENTS.md`, `scripts/AGENTS.md`, `docs/ai/protected-paths.md`, and in
`openspec/changes/adopt-ultracite-quality-toolchain/`: `design.md` L7 (Formatter), L11 (staging), section 6 (tasks FM-1..FM-3,
GEN-1b), the evidence on formatting (E8, E10, E43, E44 in `evidence.md`). Prettier stays the active formatter in this step:
**do not** change `format`, `format:check`, lint-staged, CI, editors, or remove Prettier (that is FC-1/FC-2 later).

## Scope

1. **FM-1** `oxfmt.config.mts` at the root per L7 (Prettier-compatible: Ultracite's Oxfmt preset with trailingComma "all",
   proseWrap "preserve", sortPackageJson true, sortImports false, sortTailwindcss false; the shared ignores kept except that
   `packages/database/types/currency-foundation.generated.ts` is formatted). `.prettierignore` additions L7 names (Oxfmt reads
   it): protected/verbatim paths, `openspec/changes/archive/**`, `scripts/archon-factory/pack/**`, TOML, etc. Tests: the
   config loads; ignored and protected files stay byte-identical under `oxfmt --write`; sorting stays off (fixtures).
   Record `oxfmt --list-different .` count with the new config (expect about 233 files, E10) — do not write them.
2. **FM-2** `scripts/lib/format-source.mts`: one programmatic adapter with `trusted` and `managed` profiles per L7; fails
   closed when Oxfmt is missing and on malformed input; tests.
3. **FM-3** Find every Core caller of Prettier by reference search (scripts, tests, generators, the two Python renderers);
   port each per L7 (JS/TS through the adapter; the Python renderers call `bunx --no-install oxfmt --stdin-filepath <path>`),
   keeping each consumer's behavior (transactional publication, symlink/inventory failures, exactly-once transforms, raw vs
   adapted hashes) with its existing tests green and new tests where behavior applies. A missing formatter fails publication.
4. **GEN-1b** The currency generator and `scripts/dev/postprocess-payload-importmap.mjs` format through the adapter; the
   postprocessor stops adding its `eslint-disable … TODO(AL-000)` header and strips an existing one; fixed-input tests.

## Verify (record command, exit, duration)

Focused tests for every touched script; `bun run test:unit` for scripts/docs areas (or full if feasible); `bunx prettier --check`
on touched files (Prettier is still the gate); `bun run typecheck` if TS touched; `bun run skills:verify` if skill tooling touched.

## Output

`SCRATCH\council\a1\patches\fm.patch` and `SCRATCH\council\a1\reports\fm.md` (files, the consumer inventory with how each was
ported, commands with results, open questions). SCRATCH =
`<coordinator-scratchpad>`. Short final summary.
