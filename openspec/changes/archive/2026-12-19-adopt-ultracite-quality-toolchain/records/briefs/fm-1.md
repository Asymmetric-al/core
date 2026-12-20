# Task FM-1: the formatter config proposal and its ignore and protected-bytes tests

Rules for every delegate: `SCRATCH\council\a1\common.md` (read it first; `SCRATCH` is defined there).

Your worktree starts from a commit in which the coordinator has installed the tool cohort (TC-1), `oxfmt@0.79.0` and
`ultracite@8.3.0` among them. Check that after your frozen install; if they are missing, stop and report.

Oxfmt stays **inactive** in this batch: `bun run format` and `format:check` are still Prettier, and nothing you write
may be called by a script, a hook or a workflow. The cutover (CT-0a, batch A5) activates it.

## Plan sections to read

In `openspec/changes/adopt-ultracite-quality-toolchain/design.md`:

- decision D8 (all);
- decision D2, the `coreRepoIgnores` list and the "Owned outside the usual roots" sentence;
- section 6 (the consumer list, for context only: another batch ports them);
- section 8.2, the "CT-0b" paragraph (the reviewed inventory your proposal must reproduce);
- section 10.1, row FM-1; section 9, row VR-8.

In `evidence.md`: E10, E44, E73.

Qualification material: `SCRATCH\qual\fmt\` (the option comparisons behind D8: `compat.json` is the compatible
option set; the `*.diff.txt` files show what each alternative would change).

## What to build

1. **Proposed root config** (the coordinator commits it; you may create it unstaged in your worktree to run your
   tests): `SCRATCH\council\a1\proposed\oxfmt.config.mts`, exactly D8's base options
   (`{ ...ultraciteOxfmt, trailingComma: "all", proseWrap: "preserve", sortPackageJson: true, sortImports: false,
   sortTailwindcss: false }`), the shared ignores kept except that
   `packages/database/types/currency-foundation.generated.ts` is un-ignored, and the managed-path overrides D8
   describes (no sorting on format-owned managed skill paths).
2. **Proposed `.prettierignore` additions:** `SCRATCH\council\a1\proposed\prettierignore-additions.txt`, the exact
   lines D8 lists, each checked against the tree at your base (say which already exist). Prettier reads this file
   today, so also say for each new line whether it changes what `bun run format:check` (Prettier) covers now, and
   which tracked files that affects. An addition that would hide a file Prettier currently checks must be flagged:
   the coordinator decides whether it lands now or at the cutover.
3. **Tests** `tests/unit/scripts/quality-oxfmt-config.test.ts` with fixtures under a fixtures directory that the root
   Vitest, Prettier and lint configs already exclude (show that). They run the real pinned Oxfmt from a temporary
   copy of a small fixture repository whose root holds the proposed config and ignore file, with the D8 CLI flags
   (`--no-error-on-unmatched-pattern --disable-nested-config`):
   - **ignore behavior:** each ignore class of D8 is neither reported by `--list-different` nor changed by a write;
     both sides of `!docs/ai/skills/ui-sdk/references/upstream.md` (a misformatted copy is reported and formatted, an
     excluded sibling is neither); the un-ignored generated file is checked; a file under a `coreRepoIgnores` tree
     that is in the format scope is formatted;
   - **protected bytes:** fixtures for line, block, JSX, YAML and Markdown ignore comments, the OpenSpec
     `prettier-ignore-start`/`prettier-ignore-end` range, noncontiguous list numbers, a one-entry-per-line ledger and
     a wide Markdown table under `<!-- prettier-ignore -->` keep their bytes;
   - **the unsorted cases** (E44): imports, `package.json` keys under a managed path, and Tailwind classes are not
     reordered where D8 says sorting is off; `package.json` is sorted where D8 says it is on;
   - **working directory:** the same file formatted from the repository root and from a workspace directory with the
     root as the working directory gives the same bytes; a nested config is not picked up;
   - a second pass over formatted output changes nothing.
4. **The CT-0b inventory, measured:** with the proposed config and ignore additions in place (unstaged) in your
   worktree, run the pinned Oxfmt once from the root in list mode over `.` and save the sorted list of files it would
   change to `SCRATCH\council\a1\proposed\ct0b-inventory.txt`. Give the count and compare it with E10's figure
   (about 233). Do not write any formatting to the tree. Restore the tree to your patch's state afterwards
   (`git status --short` must show only your own files and the two unstaged proposals).

## Edits for the coordinator (do not make them)

The root config file and the `.prettierignore` lines. Do not add a script entry: none lands before the cutover.

## Checks to run

Your tests by path; `bunx prettier --check` on your test and fixture-support files (fixtures that must stay
misformatted are excluded by path: say how).

## You write

- `tests/unit/scripts/quality-oxfmt-config.test.ts` and its fixtures

Proposed for the coordinator (outside your patch): `proposed\oxfmt.config.mts`,
`proposed\prettierignore-additions.txt`, `proposed\ct0b-inventory.txt`.
