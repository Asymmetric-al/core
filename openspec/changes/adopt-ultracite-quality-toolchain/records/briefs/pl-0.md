# Brief: PL-0, the ESLint parity list (linter group)

Rules: `SCRATCH\council\a1\common.md` (read first; SCRATCH is defined there). Base: branch
`chore/AL-2728-quality-toolchain` at `db72f5c92` (plan v11, inactive tools, TS-1, the formatter preparation, TS-3).
Check with `git log --oneline -1`. Run `bun install --frozen-lockfile` first. **Never end your turn while a command
runs.** Do not commit or push.

Read: `AGENTS.md`; in `openspec/changes/adopt-ultracite-quality-toolchain/`: `design.md` L2, L3, L5 (the parity
paragraph), L6 if it names the shadcn bridge, section 4 (rule policy table, for vocabulary only), the task row PL-0,
VR-4; `evidence.md` entries those cite. The repository: every ESLint config in use today (find them by reference
search: root and workspace `eslint.config.*`, `tooling/eslint-config/**`, the scripts that run ESLint, and
`tooling/eslint-config/suppressions.json` for structure only), `oxlint.config.mts`, `tooling/quality/lint.mts` and its
tests.

## Build

1. `scripts/verify/eslint-parity.mts` with `--write` and `--check`: resolve each incumbent ESLint config's effective
   rules (use ESLint's own config resolution, e.g. `calculateConfigForFile`, over one representative file per
   distinct scope: each workspace's source, its tests, scripts; no hand-copied lists) and write
   `tooling/quality/eslint-parity.json`: one entry per rule enforced at `error` (or `2`), with its scopes (globs or
   workspaces), and a mapping: `oxlint` (the Oxlint rule name and plugin), `bridge` (the six shadcn rules that stay
   on the ESLint UI bridge per the plan), or `gap` with a stated reason (the plan expects only `react-hooks/config`,
   `react-hooks/gating` and two rules that report nothing; report any other gap as a finding, do not hide it).
   `--check` regenerates in memory and fails (exit 1) on drift; setup failure exits 2.
2. A seeded-violation test, `tests/unit/scripts/quality-eslint-parity.test.ts`: for every `oxlint`-mapped rule, a
   small seed (in a fixture directory under `tests/fixtures/quality/eslint-parity/`) that violates exactly that
   rule, run through the real Oxlint binary (the launcher where practical, else the pinned binary with a temporary
   config enabling only that rule; typed rules through the TSRS backend as the launcher sets it up) and asserting the
   finding fires. Also one clean control. Keep the run fast (batch seeds per config where possible; state the time).
   Rules whose Oxlint port is a reimplementation (React Compiler rules) need the seed especially; name any rule
   whose seed does not fire, as a finding.
3. Report the counts: rules at error per source config, mapped / bridged / gaps, seeds that fired, seeds that did
   not, and any rule enforced today that Oxlint cannot express.

Do not change `oxlint.config.mts`, package scripts or CI (the coordinator wires `--check` later); propose those edits
in the report. Do not enable rules in the live config.

## Verify (command, exit, duration)

`node scripts/verify/eslint-parity.mts --check`; the new test; the launcher tests; `bunx prettier --check` on new
files; `bun run typecheck` (the scripts program now compiles `scripts/**/*.mts`).

## Output

`SCRATCH\council\a1\patches\pl-0.patch` (`git add -N` new files, then `git diff`) and `SCRATCH\council\a1\reports\pl-0.md`
(counts, the gap list with reasons, seeds that did not fire, commands with results, edits for the coordinator, open
questions). Short final summary.
