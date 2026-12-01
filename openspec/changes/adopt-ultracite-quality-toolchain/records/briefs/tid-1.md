# Task TID-1: the test-ID tool, and the evidence for repairing two uncollectable test files

Rules for every delegate: `SCRATCH\council\a1\common.md` (read it first; `SCRATCH` is defined there).

## Plan sections to read

In `openspec/changes/adopt-ultracite-quality-toolchain/design.md`:

- section 8.5, the bullet "Test IDs (TID-1)";
- section 10.1, row TID-1;
- section 9, the VR-13 entry (search for `VR-13`), only the part about test IDs and test loss;
- section 4.7, only the bullet "Collected-test parity" (search for it), and the VR-13 bullet that begins "compare the
  collected files and per-entrypoint IDs", so that the tool lists every active entrypoint.

In `evidence.md`: E67.

## What to build

1. **Prepare, but do not make, the repair of the two files that Vitest cannot collect** (E67). The coordinator makes
   these two edits; you supply the proof and the exact change.
   - `tests/unit/packages/api/missionary-directory.test.ts`: confirm it is still the one-line duplicate that E67
     describes. Prove that its tests are collected from the package's own suite: name that file and list the test IDs.
   - `tests/unit/scripts/supabase-migrations.test.ts`: write the wrap of its cases in a `describe`, changing nothing
     else, as a patch file `SCRATCH\council\a1\proposed\supabase-migrations-wrap.patch` (make the edit, save
     `git diff -- <file>` to that path, then restore the file with `git restore -- <file>`; this one restore is
     allowed). Show that the set of test names is the same before and after, apart from the added suite prefix.
   - If either file is no longer as E67 describes at your base, report what you found instead.
2. **`scripts/quality/test-ids.mts`.** It lists the test IDs of the checked-out tree per test entrypoint (each Vitest
   config that a root test command uses, and the Playwright `--list` output as its own entrypoint), as stable sorted
   JSON. Requirements from the plan:
   - file filters come before `--json` on the Vitest command line;
   - it fails (exit 2, naming the files) when any selected file has no collectable suite;
   - a `compare <base.json> <head.json>` mode prints removed, added and renamed-candidate IDs per entrypoint and
     exits 1 when an ID was removed without an entry in a moves file passed with `--moves <file>`;
   - a `--known-collection-failures <file>` option, for the A1 base only, isolates the named files, lists the rest
     normally and reports the isolated ones; without it, any collection failure is exit 2;
   - the platform is recorded in the output, and `compare` refuses two listings from different platforms.
   - It must work on Windows and on Linux. Long file lists go through a paths file or chunked arguments, never one
     long command line.
3. **The moves ledger.** `tooling/quality/test-moves/A1.json` is a registry, so the coordinator creates it. Choose a
   small, explicit schema that `compare --moves` reads, state it in your report, and write your proposed first file
   to `SCRATCH\council\a1\proposed\test-moves-A1.json`: one entry per repair above (the removed or renamed IDs, each
   mapped to its successor ID or to a reviewed deletion note). Your tests use fixture ledgers of the same schema.
4. **Tests** under `tests/unit/scripts/` for the tool: listing on a small fixture tree, the no-suite failure, the
   compare outcomes (unchanged, removed with and without a move entry, platform mismatch), the known-failures option.
   Fixture test files must not be collected by the repository's own unit run: put them where the root Vitest config
   already excludes fixtures, and show that.

## Checks to run

- your tests by path;
- `node scripts/quality/test-ids.mts list` restricted to the two files named above and their package counterparts
  (not the whole repository), once at your base (with the known-failures option) and once with your proposed wrap
  applied temporarily;
- `bunx prettier --check` on your files;
- a typecheck of the tool: find how the repository typechecks root scripts today and use the narrowest form; if none
  covers `.mts` under `scripts/`, say so in the report (a later task adds that program).

The whole-repository listing on Windows and Ubuntu is the coordinator's check; do not run it.

## You write

- `scripts/quality/test-ids.mts`
- `tests/unit/scripts/quality-test-ids.test.ts` and its fixtures

Proposed for the coordinator (outside your patch): `proposed\supabase-migrations-wrap.patch`,
`proposed\test-moves-A1.json`.
