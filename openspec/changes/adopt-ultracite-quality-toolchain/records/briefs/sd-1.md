# Task SD-1: three write modes for the shadcn upstream-review baseline

Rules for every delegate: `SCRATCH\council\a1\common.md` (read it first; `SCRATCH` is defined there).

## Plan sections to read

In `openspec/changes/adopt-ultracite-quality-toolchain/design.md`:

- decision D9, family 2 (search for `upstream-review-baseline.json`) and the "Rebind integrity" list under it;
- section 8.3, the derived-record order (step 2) and step 2 of `verify-mechanical` ("hash and identity fields in the
  record families");
- section 10.1, row SD-1; section 9, the VR-8 row.

In `evidence.md`: the entries those passages cite about the shadcn baseline.

In the repository: `scripts/verify/shadcn-diff.mjs` (all of it), its existing tests (find them with
`git grep -l "shadcn-diff" -- tests`), `tooling/shadcn/upstream-review-baseline.json` (structure only: read the first
entries of each list, not the whole file), and the memory of why this exists: editing a proof source such as
`docs/ai/rules/frontend.md` fails the pre-push `verify:shadcn-diff` until its hash in the baseline is refreshed.

## What to build

Extend `scripts/verify/shadcn-diff.mjs` with three modes. The existing verify behavior, its output and its exit codes
must not change when none of the new flags is given; show that with the existing tests, unchanged.

All three modes take repo-relative paths and map each onto whichever of the baseline's four path forms it matches
(repo-relative `proofSources` and `protectedSources`; `packages/ui/${localOnly.path}`;
`packages/ui/${files.localPath ?? files.path}` for split components, with `owners` for previews). A path that matches
no entry is an error (exit 2, naming it), never a silent no-op. Absolute paths, backslashes and `./` prefixes are
normalized; a path outside the repository is refused.

1. `--refresh-local <paths...>` (offline): recompute the local hashes of the matched entries from the working-tree
   bytes; keep `reason` and `proofs` and every other field byte-for-byte; write the file the way the script's own
   writer does today (same key order and formatting). It must make no network call: prove it in a test.
2. `--refresh-diffs <paths...>` (networked): recompute the diff and preview hashes through the same transport and
   environment allowlist that verification uses today, with the pinned shadcn CLI. Mechanical changes only: it changes
   hash fields and nothing else. There is no recording or replay mode. Tests use the script's existing seam for the
   upstream fetch (find how the current tests avoid the network and reuse that); do not add a new bypass.
3. `--amend <path> --reason <text> --evidence <ref>`: for a substantive change to a registry-owned file. It records the
   old and the new upstream diff text, updates `reason` and `proofs`, requires the evidence reference to name an
   existing test file or evidence file in the repository, and only then refreshes that entry's diff and preview
   hashes. Missing `--reason` or `--evidence`, or an evidence path that does not exist, is exit 2 with no write.

For every mode: a failed run leaves the baseline file byte-identical (write to a temporary file and rename, or
compute everything before the one write). `--help` documents the three modes.

## Tests

Add to the script's existing test file, or a sibling under `tests/unit/scripts/`, working on a temporary copy of a
small baseline fixture (never the real baseline):

- each of the four path forms resolves; an unmatched path exits 2; a Windows-style path is normalized;
- `--refresh-local` changes only the matched entries' local hash fields (compare the JSON structurally and assert
  that every other byte of the file is unchanged);
- `--refresh-diffs` changes only hash fields; a transport failure exits non-zero and leaves the file unchanged;
- `--amend` without a reason, without evidence, or with a missing evidence file exits 2 and writes nothing; with all
  three it records old and new diff text and updates the hashes;
- the default verify mode still behaves as before.

## Checks to run

Your tests and the script's existing tests by path; `bunx prettier --check` on your files;
`bunx eslint scripts/verify/shadcn-diff.mjs` only if the repository lints that file today (say which).
Do not run the real `bun run verify:shadcn-diff` more than once: it contacts `ui.shadcn.com`, which rate-limits this
machine. Do not run any mode against the real baseline.

Note for your report: pull request #2726 on develop also edits `scripts/verify/shadcn-diff.mjs`. List the functions
and line ranges you changed, so that a later merge can re-apply them.

## You write

- `scripts/verify/shadcn-diff.mjs`
- its test file under `tests/unit/scripts/` and a small baseline fixture beside the existing fixtures
