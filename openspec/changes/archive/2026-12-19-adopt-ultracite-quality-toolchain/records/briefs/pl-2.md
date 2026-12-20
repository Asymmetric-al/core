# Brief: PL-2, framework scoping, the Playwright scope and the four import tiers (linter group)

Rules: `SCRATCH\council\a1\common.md` (read first). **Exception:** you may edit the root `oxlint.config.mts`; you
still do not touch `package.json`, `turbo.json`, CI, hooks, `tooling/quality/pending.json` or records (write needed
edits under "Edits for the coordinator").

Base: `git fetch origin chore/AL-2728-quality-toolchain`. If the remote head contains a commit titled "add the
per-rule lint policy and the pending list", detach there. Otherwise detach at `60de1a3e9` and apply
`SCRATCH\council\a1\patches\pl-1.patch` (unstaged-but-applied; exclude it from your output patch). Run
`bun install --frozen-lockfile`. **Never end your turn while a command runs.** Do not commit or push.

Read: `AGENTS.md`; `docs/guides/architecture/data-access-boundary.md`; in
`openspec/changes/adopt-ultracite-quality-toolchain/`: `design.md` L2, L6, section 4.3 (import boundaries) and 4.4,
the PL-2 row, VR-3/VR-4; `evidence.md` entries they cite; `SCRATCH\council\a1\reports\pl-0.md` (F7: path-level
exceptions such as ReUI and the health route) and `reports\pl-1.md` (its "Edits for the coordinator" item 5);
`tooling/quality/eslint-parity.json`; every incumbent `no-restricted-imports` / boundary rule in the ESLint configs
(`tooling/eslint-config/**`, app `eslint.config.*`) and any existing boundary verifier script.

## Build

1. The four import tiers of design 4.3 in `oxlint.config.mts` (`no-restricted-imports` with paths/patterns by
   scope), porting every incumbent restriction and its file-specific exceptions exactly (F7), so the incumbent
   boundary is never weaker.
2. Framework scoping (Next to the four apps, React to JSX scopes, etc.) and the Playwright scope as design L6 says,
   reconciled with what PL-1 already scoped — change PL-1's blocks only where PL-2's row requires it, and say so.
3. For each tier, each framework scope and the Playwright scope: one failing and one clean fixture under
   `tests/fixtures/quality/` and a test `tests/unit/scripts/quality-lint-scopes.test.ts` running the real launcher
   config (isolated copy like PL-1's tests) that asserts the failing fixture reports exactly the intended rule and
   the clean one reports nothing.
4. New findings the tiers produce on the real tree: count them by rule and workspace. Incumbent restrictions must be
   clean already (if not, list them for LC-1, never pending); new restrictions with findings become pending entries —
   propose them as an edit for the coordinator (exact JSON lines), do not edit `pending.json`.
5. `node scripts/verify/lint-pending.mts` must still pass on your tree with your proposed entries applied; show it.

## Verify (command, exit, duration)

The new test; PL-1's pending, launcher, backend and parity suites; typed lint run (count before/after); prettier on
touched files; `tsc -p tooling/tsconfig.json` and `tsc -p scripts/tsconfig.json`.

## Output

`SCRATCH\council\a1\patches\pl-2.patch` (only PL-2's paths) and `SCRATCH\council\a1\reports\pl-2.md` (tiers with their
sources, exceptions ported, scope changes to PL-1 blocks, fixtures, new findings and proposed pending lines, commands
with results, edits for the coordinator, open questions). Short final summary.
