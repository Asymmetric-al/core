# Task SR-1: the Shadscan proof rebind tool

Rules for every delegate: `SCRATCH\council\a1\common.md` (read it first; `SCRATCH` is defined there).

## Why it exists, and for how long

While `tooling/shadscan/findings.json` exists, the pre-commit step `bun run verify:shadscan -- --staged` rejects any
commit that changes a file the ledger cites as proof ("Stale evidence") unless that file's hash in the ledger is
refreshed in the same commit. A1's next step edits the root `package.json`, which the ledger cites. Another open
change (pull request #2725) deletes this ledger; when it merges, this tool is deleted with it. Build it small.

First check that the premise holds at your base: `tooling/shadscan/findings.json` exists, the hook still has the
staged step, and the root `package.json` is cited. If any of the three is false, stop and report; build nothing.

## Plan sections to read

In `openspec/changes/adopt-ultracite-quality-toolchain/design.md`:

- decision D9: family 1, and the "Rebind integrity" list (the bullets on Shadscan, and the difference between a
  **proof** in a mechanical batch and a **note** in any other batch);
- decision D13, the row "Shadscan advisory, retirement part";
- section 8.3: the derived-record order, and step 2 of `verify-mechanical` ("hash and identity fields in the record
  families, compared structurally");
- section 10.1, row SR-1.

In `evidence.md`: E21 and E32.

In the repository: `scripts/verify/shadscan.mjs`, `scripts/verify/shadscan-policy.mjs`, their tests (find them with
`git grep -l shadscan -- tests/unit`), and the shape of `tooling/shadscan/findings.json` (read the first entries).
A qualification prototype is at `SCRATCH\qual\scripts\rebind-shadscan-proofs.mjs`; it shows the idea and is not
good enough as it stands (it rewrites the whole file through `JSON.stringify`, accepts any path, and has no tests).

## What to build

`scripts/verify/shadscan-rebind.mts`:

- `node scripts/verify/shadscan-rebind.mts <repo-relative path>...` recomputes, with the policy's own functions (import
  them; do not copy the hashing), the proof hash of every ledger entry that cites one of the named paths, and writes
  the ledger.
- It changes hash fields only. Every other byte of the ledger is preserved: key order, formatting, the trailing
  newline. Show that with a structural comparison and a byte comparison outside the changed values. If the ledger's
  on-disk format is not what `JSON.stringify(_, null, 2)` produces, find what writes it today and match that.
- A named path that no entry cites is exit 2, naming it. No path given is exit 2. A named path that does not exist in
  the working tree is exit 2. Paths are normalized to repo-relative forward-slash form; a path outside the repository
  is refused.
- `--check <path>...` writes nothing and exits 1 if any cited hash for those paths is stale, printing each one. This
  is how a commit can be pre-checked without running the scanner.
- `--list-cited` prints the sorted distinct cited paths (the plan expects the list to come from the ledger itself).
- Output: one line per rebound entry (entry id or index, path, old hash prefix, new hash prefix) and a count. A run
  that changes nothing says so and exits 0.
- A failed run leaves the ledger byte-identical.

It does not decide whether a claim still holds; that review is the committer's, recorded as a note or a proof. Say
that in the `--help` text in one sentence.

## Tests

Under `tests/unit/scripts/`, beside the existing Shadscan tests, on a temporary copy of a small ledger fixture and
fixture proof files (never the real ledger): a rebind that changes only the hash; two entries citing one file both
rebound; an uncited path; a missing file; `--check` on a stale and on a fresh entry; byte preservation; the same
hash as `shadscan-policy.mjs` computes for the fixture.

Then one real-repository control, read-only: `--check package.json` at your base exits 0, and `--list-cited`
includes `package.json`. Give the count of distinct cited paths in your report (the plan recorded 145 at an earlier
base).

## Checks to run

Your tests and the existing Shadscan unit tests by path; `bunx prettier --check` on your files; the narrowest
available typecheck of the tool (say how, or say that none exists yet for `.mts` under `scripts/`).
Do not run the Shadscan scanner itself (`bun run verify:shadscan`): on this machine it takes minutes.

## You write

- `scripts/verify/shadscan-rebind.mts`
- `tests/unit/scripts/shadscan-rebind.test.ts` and its fixtures
