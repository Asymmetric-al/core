# TC-2 — Ultracite anti-slop patch

## Summary

TC-2 is partially complete. The staged patch fixes alias scope in both rules, removes both dead helpers, and matches a real offline Bun install byte-for-byte. The worktree suite has 3 passed and 1 pending equality check; the patched scratch install passed all 4. The unpatched fail-open crash controls were not included or run, so VR-1 remains open. No commit or push.

## Files

- Added and staged: `tooling/quality/patches/ultracite@8.3.0.patch`.
- Added and staged: `tests/unit/scripts/quality-antislop-patch.test.ts`.
- Added and staged: `tests/fixtures/quality/antislop/dictionary.ts.txt`.
- Added and staged: `tests/fixtures/quality/antislop/widening.ts.txt`.
- Handoff: `council/a1/patches/tc-2.patch` (11,404 bytes; SHA-256 `7601679e633d88e468b79df02ba50bddc82c09d0b834ba87a61353514ee4f8e5`).
- Reports: `council/a1/reports/tc-2.md` and `council/a1/reports/tc-2-upstream-report.md`. All `council/` paths are relative to the supplied scratchpad. No existing tracked file changed; no root configuration, manifest, lockfile, license, or attribution edit.

## Commands and results

- `git log --oneline -1`, `git status --short --branch`: exit 0. Clean TC-2 worktree at `35748a19e` before work; baseline matches.
- `bun install --frozen-lockfile`: exit 0, 1,976 packages; workspace links healthy. Bun 1.4.3, Node v24.22.3. `bun pm ls` filtered to the cohort: exit 0; `ultracite@8.3.0`, `oxlint@1.94.0`, `oxfmt@0.79.0`, `tsrs@7.1.0-beta.tsrs2`.
- `Get-FileHash -Algorithm SHA256 node_modules/ultracite/config/oxlint/anti-slop/plugin.mjs`: `9bfb19ea9e86908fdf930103d3f1ee0825e0e0eabdf016ac54bc96ab871884c4`. The installed file’s line 2 attributes bundled revision `13909c9e07590f5a85d93c62712259fe14a883f7` (both matched).
- Red: `bunx vitest run tests/unit/scripts/quality-antislop-patch.test.ts`: exit 1, 2 failed. Unmodified rules each emitted line 6 in addition to the expected line 8. These were assertion failures, not load errors.
- Patched bytes derived against the installed file equal the qualification copy after removal of the two dead helpers. Patched SHA-256: `ce97104bb4e558e0f3572b1c630e1d14dd1e8ae1a8991dce52ca5d7b16845ebb`. `git apply --stat -- tooling/quality/patches/ultracite@8.3.0.patch`: exit 0; one file, 14 insertions, 27 deletions, six hunks.
- Green: `bunx vitest run tests/unit/scripts/quality-antislop-patch.test.ts --reporter=verbose`: exit 0; 1 file, 3 passed / 1 explicitly skipped. Two fixtures × two real Oxlint invocations. The pending equality test is named for the missing manifest entry.
- `bunx prettier --check tests/unit/scripts/quality-antislop-patch.test.ts` and `bunx prettier --check --parser typescript tests/fixtures/quality/antislop/dictionary.ts.txt tests/fixtures/quality/antislop/widening.ts.txt`: both exit 0, 1 test file and 2 fixtures respectively.
- `bunx prettier --file-info tooling/quality/patches/ultracite@8.3.0.patch`: exit 0, `ignored: false`, `inferredParser: null`. Explicit `bunx prettier --check tooling/quality/patches/ultracite@8.3.0.patch`: exit 2, no inferred parser. No formatting was applied; see ignore recommendation below.
- `bunx tsc --ignoreConfig --noEmit --strict --skipLibCheck --target es2024 --module esnext --moduleResolution bundler --resolveJsonModule --types node tests/unit/scripts/quality-antislop-patch.test.ts`: exit 0, zero diagnostics. Same restricted command on the two scratch `.ts` copies of the fixtures (without `--resolveJsonModule`): exit 0, zero diagnostics.
- Offline Bun consumer (outside checkout only): `bun install --offline --ignore-scripts --backend copyfile` initially exited 1 resolving Vitest transitives from local metadata. With just the pinned Ultracite dependency and the proposed patch entry, same command exited 0 (85 packages). Reused the already-installed pinned Vitest/Oxlint tooling via temporary junctions; the Ultracite package was physically installed by Bun. `node node_modules/vitest/vitest.mjs run tests/unit/scripts/quality-antislop-patch.test.ts --reporter=verbose`: exit 0, 4 passed / 0 skipped. The installed hash matched the patched hash independently.
- Scratch stale-install control: same Vitest command with `-t "matches the bytes installed by Bun"`: exit 1, 1 failed equality / 3 filtered. Restored the scratch bytes; the working checkout was never patched in place.
- Draft upstream example, using the pinned `node .../oxlint/bin/oxlint -c <config> --format json --threads 1 example.ts`: upstream exit 1, one false diagnostic on line 4; patched exit 0, no diagnostics.
- `git diff --cached --check`: exit 0; `git diff --cached --numstat`: 4 files / 262 insertions. `git diff --cached --binary --output=<scratch>/council/a1/patches/tc-2.patch`: exit 0; `git apply --check <handoff>` in an empty scratch directory: exit 0.
- Not run: unpatched crash controls, whole-tree lint/equality comparison, Linux/WSL, full unit suite, full lint/typecheck, CI. No network in the tests, no upstream submission, and no changes to the active lint policy.

## Controls

| Input                                                                 | Observed result                                                                                                                   |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Dictionary: unrelated caller parameter, concrete entry, unknown entry | Upstream returned the exact dictionary rule at 6 and 8; patched returned it only at 8. Valid concrete entry at 7 stayed clean.    |
| Widening: unrelated caller parameter, literal key, broad key          | Upstream returned the exact widening rule at 6 and 8; patched returned it only at 8. Literal key at 7 stayed clean.               |
| Worktree without a patch entry                                        | Equality reported PENDING, not pass.                                                                                              |
| Scratch manifest with the entry and real Bun-patched bytes            | Equality executed and passed; reverse application recovered the independently pinned pristine SHA-256 before forward application. |
| Scratch with the entry but unpatched installed bytes                  | Equality executed and failed.                                                                                                     |
| Unpatched fail-open crash inputs for both rules                       | Not authored or run. No new crash evidence; do not count the non-crashing controls as a substitute or VR-1 as complete.           |

## Differences from the plan

- `design.md:284`, `:1306` and `:1430` in the named change specify 15 fixtures; the brief requests minimal coverage. Two non-crashing fixture files, one per rule, each distinguish a false positive, a valid case and a genuine finding. They do not cover the brief’s crash matrix. The upstream report is a draft only, per the brief (`design.md:285` otherwise calls for posting).
- `evidence.md:421` says five lookup sites. The installed `plugin.mjs:768`, `:799`, `:891`, `:922` are the four consumers requiring change; `plugin.mjs:632` is the separate resolver that already uses a scoped pair. It was not changed.
- `vitest.config.mts:78` selects test globs; `tests/fixtures` is outside them. `eslint.config.mjs:9` and `tooling/eslint-config/base.mjs:28` select JavaScript/TypeScript extensions; no global exclusion for `tests/fixtures/quality`. The `.ts.txt` fixtures are data, copied to `.ts` only in temporary Oxlint folders. `.gitattributes:32` already fixes their EOL to LF.
- The brief calls for the post-entry equality check. It is deliberately still pending in Core, but was run with both success and failure in a physically separate offline Bun consumer. That is not a Core installation check or a corpus-level comparison.

## Edits for the coordinator

1. In root `package.json:287`, preserve the existing entries and add `"ultracite@8.3.0": "tooling/quality/patches/ultracite@8.3.0.patch"` to `patchedDependencies`. Keep the devDependency at `8.3.0`; coordinator supplied the 8.3.1 byte-identity result, not remeasured here.
2. Regenerate `bun.lock` with `bun install`, run `bun install --frozen-lockfile` on a clean install, then rerun the focused Vitest command and confirm that equality executed (no skip).
3. Add `tooling/quality/patches/*.patch` to `.prettierignore` for explicit-file checks. Add `tooling/quality/patches/*.patch text eol=lf` to `.gitattributes` alongside line 43: the existing rule is only for ESLint patches and Git warned this patch would otherwise check out as CRLF on this machine. These edits were not made.

## Open questions

- VR-1 is open: the requested executable crash controls are not part of this handoff. The coordinator should not activate the toolchain or mark that criterion verified on the basis of these passing tests.
