# Task VQ-1: the `verify:quality` runner with the A1 checks

Rules for every delegate: `SCRATCH\council\a1\common.md` (read it first; `SCRATCH` is defined there).

Your worktree starts from a commit that already contains the tools your checks call. Confirm each is present and read
its tests for its interface: `scripts/quality/content-pins.mts` and `pin-amend-proof.mts` (AP-1),
`tooling/quality/lint.mts` with `tooling/quality/policy.mts` and `tooling/quality/lib/chunk.mts` (TC-3),
`tooling/quality/verify-mechanical.mts` (VM-1), `scripts/verify/shadcn-diff.mjs` (SD-1) and, while the Shadscan
ledger exists, `scripts/verify/shadscan-rebind.mts` (SR-1). If one is missing, say so at the top of your report.

## Plan sections to read

In `openspec/changes/adopt-ultracite-quality-toolchain/design.md`:

- section 7.1: the `verify:quality` row and the whole activation table (you build the A1 row; later rows are added by
  later batches, so the runner must make adding a row a small, local change);
- section 7.2, the bullet "Commit range for per-commit checks";
- decision D2, from "`verify:quality` shares the same list" to the end of the "Guards" list;
- decision D3, the bullets "There is no Oxlint suppression file at any point" and "Writer flags";
- decision D5, the bullet that begins "`verify:quality` rejects new authored JS" (the allowlist is exact);
- decision D9, "Rebind integrity" (every family; proof or note) and family 3 (the React Doctor ledger);
- section 10.1, row VQ-1; section 9, rows VR-6 and VR-8.

In `evidence.md`: E72, and the entries those passages cite.

## What to build

`tooling/quality/verify-quality.mts`: a runner over a table of named checks. Each check has an ID, the batch that
activates it, a function, and a one-line description; `--list` prints the table; `--only <id>` runs one; the default
runs every active check and prints one line per check (pass, fail with the reason and path, or skipped with the
condition), then exits 0, 1 (a check failed) or 2 (a check could not run). A check that cannot run is never a pass.

The A1 checks:

1. **New authored JS and TS→JS renames:** in the commit range, no new authored `.js`/`.mjs`/`.cjs`/`.jsx` file in the
   owned scope and no rename from a TypeScript extension to a JavaScript one, except the exact allowlist of D5.
2. **Writer-flag refusal:** `lint.mts` exits 2 on each writer flag (call its exported function or the CLI on an
   empty fixture).
3. **Root-entry guard:** `lint.mts` refuses a `-c` path outside the repository root; no nested Oxlint config and no
   Biome config exists at the repository root or a workspace root.
4. **No `oxlint-suppressions.json`** tracked at any path; the proposed `retired.json` lists it from the start.
5. **Content-pin inventory:** `content-pins.mts inventory` (compare mode) exits 0.
6. **Rebind integrity:** in the commit range, any change to a hash or identity field in the record families of D9
   (the Shadscan ledger while it exists, the shadcn baseline, the skill audit, pin-bearing tests) has a proof
   (`tooling/quality/amendments/<batch>.json`, validated by `pin-amend-proof.mts`) or a note
   (`tooling/quality/rebind-notes/<batch>.json`: entry, claim re-checked, reviewer, evidence). Choose the note
   schema, state it in your report and validate it.
7. **The React Doctor ledger is unchanged** in the commit range, except its deletion arriving from develop.
8. **Path classification:** every tracked JS/TS-family path is owned (in the lint scope) or matched by exactly one
   ignore with a reason, using the function `lint.mts`/`policy.mts` exports. Stream the file list.
9. **`verify-mechanical` fixture controls:** run VM-1's fixture controls through its exported entry (not a nested
   Vitest run), so that a broken verifier fails this check.

**The commit-range resolver** (section 7.2), exported and used by checks 1, 6 and 7: from `CI_EVENT_NAME`,
`CI_BASE_SHA` and `CI_HEAD_SHA` for the four events; an all-zero or missing base falls back as the plan states; a
base equal to the head resolves to `HEAD^..HEAD`; locally, without those variables, the range is
`merge-base(origin/develop, HEAD)..HEAD`, and a missing `origin/develop` is exit 2 with the fetch command to run.

**Registries are the coordinator's.** Write your proposals to `SCRATCH\council\a1\proposed\`: `retired.json` (schema
plus its first entry) and, if your note check needs one, an example `rebind-notes-example.json`. Your tests use
fixture registries of the same schema.

## Tests

`tests/unit/scripts/quality-verify-quality.test.ts`, on fixture repositories in temporary directories: for every
check one passing case and its negative control (the plan names several: a committed `oxlint-suppressions.json`; a
TS→JS rename; an unowned path; a hash change with neither proof nor note; a changed React Doctor record); the
resolver's cases from VR-6 (four events, a new branch, a merge commit, base equal to head); `--list`, `--only`, the
exit codes, and a check that throws being reported as exit 2.

Then one real-repository run in your worktree: `node tooling/quality/verify-quality.mts` on your base. Report every
check's result. A failing check on the real tree is a finding to report, with the paths, not something to hide by
loosening the check.

## Edits for the coordinator (do not make them)

The root script line `"verify:quality": "node tooling/quality/verify-quality.mts"`, the registry files, and where
`bun run lint` or CI should call it (the plan activates those calls at the cutover; say what the plan requires at
A1 and quote the sentence).

## Checks to run

Your tests by path; `bunx prettier --check` on your files; the narrowest available typecheck of the runner.

## You write

- `tooling/quality/verify-quality.mts`, with check modules under `tooling/quality/lib/` if one file grows too large
  (the plan's layout for `tooling/quality/` has no other code directory)
- `tests/unit/scripts/quality-verify-quality.test.ts` and its fixtures

Proposed for the coordinator (outside your patch): `proposed\retired.json`, `proposed\rebind-notes-example.json`.
