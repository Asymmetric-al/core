# Task VM-1: the mechanical-batch verifier and its scratch tree

Rules for every delegate: `SCRATCH\council\a1\common.md` (read it first; `SCRATCH` is defined there).

Your worktree starts from a commit that already contains the cohort (TC-1: `oxfmt@0.79.0` and the rest) and three
integrated tools you build on: `scripts/quality/content-pins.mts` with `scripts/quality/pin-amend-proof.mts` (AP-1),
`scripts/verify/shadcn-diff.mjs` with its refresh modes (SD-1) and, while the Shadscan ledger exists,
`scripts/verify/shadscan-rebind.mts` (SR-1). Check that they are present; if one is missing, say so at the top of
your report and build against its interface as its tests describe it.

## Plan sections to read

In `openspec/changes/adopt-ultracite-quality-toolchain/design.md`:

- section 8.3 (all of it: the writer, the derived-record order, the four verifier steps, the controls);
- decision D9 (all), and D8's "Working directory" and "Format scope" paragraphs;
- section 8.2, the CT-0b paragraph; section 8.5, the sentence on `scratch.mts` in the fault-patch bullet;
- section 10.1, row VM-1 (note what is built at A1 and what waits for A3); section 9, row VR-8;
- section 7.1, the A1 row of the activation table (your fixture controls are what `verify:quality` runs).

In `evidence.md`: E21, E32, E48, E57, E68, and any other entry section 8.3 cites.

## What to build (A1 scope only)

1. **`tooling/quality/scratch.mts`**: `provide(commit)` returns a worktree at that commit with its own frozen install,
   reused when the same commit and lockfile are asked for again, in a directory outside the repository's working
   tree. It never touches the caller's working tree or index. A failed install is an error (exit 2), never an empty
   tree. It has a `--dispose` mode. On Windows and Linux.
2. **`tooling/quality/verify-mechanical.mts <base> <head> --transform <oxfmt|m1|m2:rule>`**, implementing the four
   steps of section 8.3 in the order the commit was produced:
   - step 0: `bun.lock` identical at base and head, else fail;
   - step 1 (replay) for the `oxfmt` transform: in the scratch tree at base, run the pinned Oxfmt from the root with
     the D8 flags, exactly as the writer will. Until the cutover `bun run format` is still Prettier, so the replay
     calls the pinned Oxfmt binary directly (row VM-1). The `m1` and `m2:<rule>` transforms are **not** built now:
     selecting one exits 2 with "available from batch A3 (FIX-1)", and the dispatch is a table so that adding them
     is a data change plus their replay function;
   - step 2 (proved derived edits): apply only the edit kinds that `derived-records.json` authorizes, each validated
     as it is applied, in the writer's dependency order: skill outputs and audit hashes; SR-1 (while the ledger
     exists) and SD-1 records; pin amendments with their add-only record (through `pin-amend-proof.mts`); the UI
     ledger (decreases and removals only);
   - step 3 (equality): the result equals head, blob for blob, over every changed path;
   - step 4 (verifiers): run the listed verifiers, with the networked one only when asked (`--networked`), and assert
     that `docs/qa/react-doctor/exceptions.json` is byte-identical to base.
     Exit 1 on a verification failure, naming the first differing path and the step; exit 2 on a setup failure.
3. **`derived-records.json`** is a registry, so the coordinator commits it. Write your proposed file to
   `SCRATCH\council\a1\proposed\derived-records.json`: every registered derived file or family with the fields that
   may change and the tool that regenerates it. Your tests use fixture registries of the same schema.
4. **Tests** `tests/unit/scripts/quality-verify-mechanical.test.ts` and `quality-scratch.test.ts`. The controls of
   section 8.3 that can run now do so on small fixture repositories built in temporary directories (`git init`, a
   base commit, a head commit produced by a stand-in transform that the test injects through the verifier's replay
   table; the fixture must not need a real install: inject the scratch provider). Each control in the "Controls"
   paragraph of section 8.3 is one named test: those that pass, and those that must fail (an unrelated assertion
   edit beside a pin, a second changed comment, a non-hash field change in a record, a source edit outside the
   transform, a changed `bun.lock`, a changed React Doctor record, a structurally correct record left unformatted).
   Controls that need the real writers (CT-0b, M1, M2) are listed in your report as "runs in batch A5/A7/A8", not
   faked.
5. One real-repository smoke run, read-only: `verify-mechanical <base> <base> --transform oxfmt` on your base commit
   must fail in a defined way or pass trivially; say which and why. Do not run a full replay of Oxfmt over the
   repository's history.

## Edits for the coordinator (do not make them)

`tooling/quality/derived-records.json` (from your proposal). No script entry: `verify:quality` calls the fixture
controls once its runner exists.

## Checks to run

Your tests by path; `bunx prettier --check` on your files; the narrowest available typecheck of the two tools.

## You write

- `tooling/quality/verify-mechanical.mts`, `tooling/quality/scratch.mts`
- `tests/unit/scripts/quality-verify-mechanical.test.ts`, `tests/unit/scripts/quality-scratch.test.ts` and fixtures

Proposed for the coordinator (outside your patch): `proposed\derived-records.json`.
