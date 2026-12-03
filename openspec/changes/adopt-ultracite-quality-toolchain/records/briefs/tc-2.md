# Task TC-2: the Ultracite anti-slop patch and its fixtures

Rules for every delegate: `SCRATCH\council\a1\common.md` (read it first; `SCRATCH` is defined there).

Your worktree starts from a commit in which the coordinator has already installed the tool cohort (TC-1):
`ultracite@8.3.0`, `oxlint@1.94.0`, `oxfmt@0.79.0`, `tsrs@7.1.0-beta.tsrs2`. Check that with
`bun pm ls 2>/dev/null | grep -E "ultracite|oxlint|oxfmt|tsrs"` after your frozen install; if they are missing, stop and report.

## Plan sections to read

In `openspec/changes/adopt-ultracite-quality-toolchain/design.md`:

- decision D1 (the cohort table and the "Lockfile" paragraph);
- decision D5, from its start to the end of the bullets about the patch (search for `TC-2 strips the dead helpers`);
- section 4.1 (the per-rule anti-slop policy), only the rows for `no-unsafe-dictionary-type` and
  `no-known-value-widening`;
- section 10.1, row TC-2; section 9, row VR-1.

In `evidence.md`: E18, E22, and any entry D5 cites for the alias defect and upstream issue #60.

Qualification material: `SCRATCH\qual\patched\antislop-60.diff`, `SCRATCH\qual\patched\plugin.mjs`,
`SCRATCH\qual\scripts\patch-antislop.mjs`, `SCRATCH\qual\crash\` (the configs and the input that crash the unpatched
plugin). Treat them as a starting point to be re-derived against the installed package, not as the answer.

## What to build

1. **Verify the unpatched package first.** The installed `ultracite@8.3.0` anti-slop `plugin.mjs` must have SHA-256
   `9bfb19ea9e86908fdf930103d3f1ee0825e0e0eabdf016ac54bc96ab871884c4`, and the bundled anti-slop revision must be
   `13909c9e07590f5a85d93c62712259fe14a883f7`. If either differs, stop and report.
2. **The patch file** `tooling/quality/patches/ultracite@8.3.0.patch`, in the format Bun's `patchedDependencies`
   applies (produce it with `bun patch` in a scratch copy outside the repository, or by hand in the same format; do
   not run `bun patch --commit` in your worktree, because it edits the manifest and the lockfile). It fixes the alias
   defect that crashes the two rules, and removes the dead helpers `resolvedSubstitutionArgument` and
   `isUnappliedReferenceTo`. It changes nothing else. The package's license and attribution files are untouched.
3. **The regression test** `tests/unit/scripts/quality-antislop-patch.test.ts` (the plan says 15 fixtures; use the
   smallest set in which every fixture earns its place: each crash case, and a positive and a negative case for
   each of the two rules; say how many you ended with and why) with fixtures under
   `tests/fixtures/quality/antislop/` (or wherever the root Vitest and lint configs already exclude fixtures; show
   that). The fixtures exercise both rules, positive and negative, including the alias cases that crash the unpatched
   plugin. The test runs the real pinned Oxlint binary on each fixture with a minimal config that loads the plugin
   from a given path, and asserts exact rule IDs and line numbers. It runs each fixture twice: against a patched copy
   of the plugin (apply your patch file to a copy of the installed `plugin.mjs` in a temporary directory) and against
   the unpatched file, and asserts that the unpatched run crashes on the crash fixtures ("Error running JS plugin")
   while the patched run reports findings. That way the test proves the patch without depending on the manifest
   entry, and keeps proving it after the coordinator adds the entry.
4. **The equality check:** a test that the patched copy your test builds is byte-identical to what Bun installs once
   the `patchedDependencies` entry exists. Until the coordinator adds the entry this test must detect that state and
   report itself as pending in a way that cannot be mistaken for a pass (a clearly named skipped test whose skip
   condition is "the manifest has no ultracite patch entry"); after the entry exists it must run.
5. **A draft upstream report** for anti-slop issue #60 at `SCRATCH\council\a1\reports\tc-2-upstream-report.md`: the
   defect, a minimal reproduction, the fix. Do not post it anywhere.

## Edits for the coordinator (do not make them)

State the exact `patchedDependencies` line for the root `package.json`. The coordinator adds it, regenerates
`bun.lock` and reruns your tests.

## Checks to run

Your test by path; `bunx prettier --check` on your files (the patch file is not formatted: say whether Prettier
would touch it and which ignore entry is needed).

## You write

- `tooling/quality/patches/ultracite@8.3.0.patch`
- `tests/unit/scripts/quality-antislop-patch.test.ts` and its fixtures
