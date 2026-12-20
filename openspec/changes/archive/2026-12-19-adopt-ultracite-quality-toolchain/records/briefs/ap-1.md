# Task AP-1: the content-pin inventory and the amendment proof tool

Rules for every delegate: `SCRATCH\council\a1\common.md` (read it first; `SCRATCH` is defined there).

## Plan sections to read

In `openspec/changes/adopt-ultracite-quality-toolchain/design.md`:

- decision D9, family 5 "Content pins (AP-1)" and the "Rebind integrity" list under it;
- section 8.3: step 3 of the derived-record order, and step 2 of `verify-mechanical` (the bullet "pin amendments in
  pin-bearing tests" and the bullet "add-only creation of `tooling/quality/amendments/<batch>.json`"), and the
  "Controls" paragraph;
- section 8.1, the bullets "Base refresh (IN-0)" and "CTI";
- section 10.1, row AP-1; section 9, the VR-8 row;
- decision D13, the row "Acceptance pins become rules (#2706, PR #2716)".

In `evidence.md`: E48, E57 and any other entry those passages cite about pins.

In the repository, as examples of each pin kind (read the cited lines, not the whole files):

- `tests/unit/acceptance/issue-2258/harness.ts` (blob-id pins and the provenance-comment convention near line 41);
- `tests/unit/acceptance/issue-2221/` (`BASE_CI_BYTES`, `BASE_CI_SHA256`, `BASE_CI_DOC_SHA256`);
- `tests/unit/acceptance/issue-2153/` (the 16-hex pin `c8bd1a2b9f625673`);
- `tests/unit/acceptance/issue-2201/` (`CI_PRINTS`, and `merge-group.acceptance.test.ts` near lines 171 to 179);
- `tests/unit/acceptance/issue-2364/static.acceptance.test.ts` (lines 137 and 187: git-history equality).
  Some of these may have changed or gone at your base (another change is replacing pins with rules). Inventory what is
  there; report what the plan names that you did not find.

## What to build

1. **`scripts/quality/content-pins.mts`** with two commands.
   - `inventory [--write]`: a static scan of `tests/**` and `scripts/**` (tracked files, streamed from Git) for the
     five pin kinds of D9:
     (a) 64-hex and 16-hex literals with their subject paths;
     (b) workflow-fingerprint tables;
     (c) git-history equality assertions (`git show`, `git diff` or `merge-base` output compared with a named path);
     (d) byte-length and slice constants;
     (e) path-bound digests of 16 or more hex characters computed from working-tree bytes, including git blob ids and
     `createHash` or `ls-tree` comparisons. The scanner keys on a digest literal plus a repository path in the
     same declaration or assertion.
     Each record has: the pin-bearing file, line, kind, the literal, the subject path or paths, and the operation
     that produces the value from the subject (sha256 of bytes, a 16-hex prefix of it, git blob id, byte length, a
     named slice, a fingerprint function, or `unknown` when the scanner cannot tell). `unknown` is allowed in the
     record and counted in the summary; it is never guessed. Output is sorted and stable.
     `--write` writes `tooling/quality/content-pins.json`; without it the command compares against the committed file
     and exits 1 on any difference (that is the `verify:quality` check).
   - `affected --base <rev> [--head <rev> | --paths-file <file>]`: lists the pins whose subject paths differ between
     the two revisions, or appear in the NUL-separated paths file. This is what a batch runs before its first edit.
2. **`scripts/quality/pin-amend-proof.mts`**: validates an amendment list `tooling/quality/amendments/<batch>.json`
   (entries: file, old text, new text, pin kind, subject, proof type). For each entry it:
   - checks that the old text occurs exactly once in the base file and that the new text differs from it only in the
     pin literal and in at most one adjacent comment line that names this change and the batch (the provenance note);
     anything else fails;
   - **reproduction proof:** recomputes the old value from the base subject bytes and the new value from the head
     subject bytes with that pin's recorded operation; both must match the literals;
   - **put-back proof** (workflow fingerprints and byte pins on a semantically edited file): restoring the named
     lines of the base into the head subject reproduces the reviewed old fingerprint;
   - exits 1 on a failed proof and 2 on a malformed list. An entry with operation `unknown` cannot be proved and
     fails. The list file is add-only: an existing entry that changed fails.
     Subject bytes at a revision come from `git cat-file` (batch form), not from the working tree.
3. **Tests** under `tests/unit/scripts/`, on small fixture repositories created in a temporary directory (a `git init`
   with two commits), covering: one positive and one negative per pin kind for the scanner; the stable sorted
   output; `affected` by revision range and by paths file; for the proof tool, a passing reproduction proof for a
   sha256 pin, a 16-hex pin, a blob-id pin and a byte-length pin; a passing put-back proof; and these failures: a
   changed assertion beside the pin, a second changed comment line, a wrong new value, an `unknown` operation, a
   modified existing entry.

Do not create `tooling/quality/amendments/` entries for real pins: no batch has amended one yet. The real
`tooling/quality/content-pins.json` is the coordinator's to generate and commit: give the command an
`--out <file>` option, write the real inventory to `SCRATCH\council\a1\proposed\content-pins.json`, and give its
counts per kind in your report with ten sample records per kind, so the coordinator can check the scanner against
the plan's named pins. Say for each pin
the plan names whether the inventory lists it, and with which kind and operation.

## Checks to run

Your tests by path; in a temporary fixture repository, `inventory` must exit 0 right after `--write` and exit 1
after one pin literal changes; `bunx prettier --check` on your files; the narrowest available
typecheck of your two tools (say how, or say that none exists yet for `.mts` under `scripts/`).

## You write

- `scripts/quality/content-pins.mts`, `scripts/quality/pin-amend-proof.mts`
- shared helpers only under `scripts/quality/lib/` if both tools need them
- `tests/unit/scripts/quality-content-pins.test.ts`, `tests/unit/scripts/quality-pin-amend-proof.test.ts`

Proposed for the coordinator (outside your patch): `proposed\content-pins.json`.
