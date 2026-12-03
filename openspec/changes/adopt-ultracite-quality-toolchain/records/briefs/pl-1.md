# Brief: PL-1, the per-rule lint policy and the pending list (linter group)

Rules: `SCRATCH\council\a1\common.md` (read first; SCRATCH is defined there). **Exception for this task:** you may
edit the root `oxlint.config.mts` (the policy lives there) and add `tooling/quality/pending.json`; you still do not
touch `package.json`, `turbo.json`, CI, hooks or records — write those edits under "Edits for the coordinator".

Base: branch `chore/AL-2728-quality-toolchain` at its current remote head (fetch it; it contains PL-0's commit
"record the ESLint parity list" — if that commit is not yet on the remote, use `6013f3fd2` and apply
`SCRATCH\council\a1\patches\pl-0.patch` first, unstaged-but-applied, and exclude it from your output patch). Run
`bun install --frozen-lockfile`. **Never end your turn while a command runs.** Do not commit or push.

Read: `AGENTS.md`; in `openspec/changes/adopt-ultracite-quality-toolchain/`: `design.md` L2, L3, L5, L6, L10,
section 4 (4.1–4.5 all), section 5, the PL-1/PL-2 task rows, VR-3/VR-4; `evidence.md` entries those cite (E6, E25,
E27 at least); `tooling/quality/eslint-parity.json` and `SCRATCH\council\a1\reports\pl-0.md` (its findings F1–F7);
`oxlint.config.mts`, `tooling/quality/lint.mts`.

## Build

1. **Fresh counts.** Through the launcher (`node tooling/quality/lint.mts --typed --format json`, the TSRS backend),
   count findings per rule per workspace and per scope (product / tests / scripts) with every rule of the policy on.
   Record the counts as a generated, checked artifact in the change directory (`lint-counts.json`, with the command
   and revision). State the time and peak memory of the run.
2. **The policy in `oxlint.config.mts`**: design section 4 (anti-slop rules 4.1, the preset adaptations 4.2, the
   TanStack rules 4.4; import boundaries 4.3 belong to PL-2, leave them out), every PL-0 `oxlint`-mapped rule in its
   recorded scope (keep TS-only/JS-only scopes literal — widening is a policy choice you may propose, not make),
   the test and script profile with one stated reason per rule that differs from product, and the last override
   block that reads `tooling/quality/pending.json` and turns those entries off.
3. **`tooling/quality/pending.json`**: one entry per rule (or rule + workspace where a rule is large) that still has
   findings, each naming the repair task (`RS-<area>` per design 4.5) and its count. **A rule the repository enforces
   today at error (PL-0) is never pending** — those findings are listed separately for the cutover to repair.
4. **`scripts/verify/lint-pending.mts`** (`verify:lint-pending` proposed): fails if an entry's scope is already
   clean (the entry must be deleted), if an entry names a rule not in the policy, if a parity rule is pending, or if
   the file is malformed; exit codes 0/1/2 like the launcher. Tests with fixtures.
5. **PL-0 open points** to settle and record: F1 `react/no-deprecated` — propose: a stated gap (React 19 removed most
   of what it flags) plus enabling Oxlint's `react/no-find-dom-node`, `react/no-render-return-value` and
   `react/no-unsafe` where they are not already on; F2 — report the raw ESLint count of
   `react-hooks/preserve-manual-memoization` (or its configured name) over the four apps with the incumbent config.
6. The launcher with the new config must stay clean on the tree (exit 0) once the pending list is applied, apart from
   the parity-rule findings, which you list with counts by rule and workspace for the cutover.

## Verify (command, exit, duration)

The launcher run with the policy (`--typed`) before/after pending; `verify:lint-pending` and its tests; the launcher,
backend and parity tests; `bunx prettier --check` on touched files; `tsc -p tooling/tsconfig.json` and
`tsc -p scripts/tsconfig.json`; the program inventory `--check` (regenerate with `--write` if you add TS files).

## Output

`SCRATCH\council\a1\patches\pl-1.patch` and `SCRATCH\council\a1\reports\pl-1.md`: the counts table (rule × scope ×
workspace, top 30 plus totals), the pending entries, the parity-rule findings the cutover must repair, policy choices
with reasons, F1/F2 results, commands with results, edits for the coordinator, open questions. Short final summary.
