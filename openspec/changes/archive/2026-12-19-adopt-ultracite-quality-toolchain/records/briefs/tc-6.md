# Task TC-6: qualify `@shadcn/lint` 0.2.5 against 0.2.3 with Core's patch

Rules for every delegate: `SCRATCH\council\a1\common.md` (read it first; `SCRATCH` is defined there).

This task writes **no repository file**. It is a qualification: you measure, and you hand back a report and its
raw outputs. Nothing is applied until a later batch (W-UI).

## Plan sections to read

In `openspec/changes/adopt-ultracite-quality-toolchain/design.md`:

- decision D1, the `@shadcn/lint` row; decision D12 (all);
- section 10.1, row TC-6; section 9, row VR-4.

In `evidence.md`: E16, E60, E61, E63, and any entry D12 cites about the patch or the health probes.

In the repository: `tooling/eslint-config/` (the bridge: `lint.mjs`, `health.mjs`, the design-system layer, the patch
`tooling/eslint-config/patches/@shadcn%2Flint@0.2.3.patch`), and the twelve suites
`tests/unit/scripts/design-system-*.test.ts`.

Core filed five upstream issues for the repairs its patch makes (shadcn-ui/lint #134, #135, #136, #137 and a comment
on #129). You may read those public issues and the 0.2.5 changelog; send nothing to any outside service that names
this repository or its owner.

## What to do

Work in a scratch directory **outside** your worktree for anything that installs 0.2.5 (for example
`SCRATCH\council\a1\tc6-work\`): a copy of `tooling/eslint-config` with its own minimal manifest pinned to 0.2.5
unpatched, installed there with a private Bun cache directory. Never change a manifest, the lockfile or
`node_modules` of your worktree.

1. **Provenance:** the 0.2.5 tarball's integrity, its repository commit, and a file-by-file diff of the published
   rule sources between 0.2.3 and 0.2.5. Say for each of Core's five patch repairs whether 0.2.5 contains an
   equivalent fix, a different fix or none, quoting the lines.
2. **Rule behavior:** run the twelve `design-system-*` suites as they are (0.2.3 with the patch, in your worktree)
   and record the result. Then run the same suites against 0.2.5 unpatched from your scratch copy (point the suites'
   plugin resolution at the scratch install by the narrowest means, such as a temporary alias in a copied Vitest
   config in the scratch directory; do not edit the suites). Record every difference by test name.
3. **Report parity on real code:** run the bridge's raw report (`--raw`, read-only, no ledger) over
   `packages/ui` with 0.2.3 plus patch and with 0.2.5, and diff the findings by file, rule and line. The ledger
   counts must be reproducible with the chosen version.
4. **Health probes:** run `health.mjs` with each version; then check that the six rules load and report through
   Oxlint 1.94.0 as a JS plugin for each version (a minimal Oxlint config in scratch that loads the plugin; one
   positive and one clean fixture per rule). A rule that cannot load through Oxlint in one version is decisive.
5. **Recommendation:** 0.2.3 with the patch moved, or 0.2.5 unpatched, with the evidence that decides it. If they are
   not equivalent, list exactly what differs and what it would cost to accept 0.2.5.

## Hand back

- the report `SCRATCH\council\a1\reports\tc-6.md` (versions, commands, exit codes, counts, the differences, the
  recommendation);
- raw outputs under `SCRATCH\council\a1\tc6-work\out\`.
  There is no patch file for this task. `git status --short` in your worktree must be empty at the end.

## Limits

Set `CORE_LINT_PARALLEL=1`. Run the twelve suites by path, not the whole unit suite. Do not run
`bun run verify:shadcn-diff`.
