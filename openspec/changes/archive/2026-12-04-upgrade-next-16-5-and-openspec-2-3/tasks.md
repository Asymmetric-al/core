## 1. Framework and workspace

- [x] 1.1 Upgrade and resolve the framework and its companions in all consuming workspaces.
- [x] 1.2 Reconcile the shipped docs and agent guidance with Core's supported applications.
- [x] 1.3 Exercise the selected 16.5 improvements and record the rationale for the experimental options.

## 2. Specification toolchain

- [x] 2.1 Refresh OpenSpec, the eight curated project skills, their provenance and mirrors using the reviewed source.
- [x] 2.2 Integrate stage-specific guidance, including task slices, read-only verification and merge-before-archive.
- [x] 2.3 Exercise the pinned CLI, failure and resumption paths, existing parser consumers, and strict contract and skill gates.

## 3. Integration verification

- [x] 3.1 Verify reproducible dependency resolution, affected tests and the fast preflight.
- [x] 3.2 Exercise representative application development and production behavior.
- [x] 3.3 Independently review the integrated changes and verify fixes.
- [x] 3.4 Submit the changes to `develop` for review, verify required CI on the reviewed head, and record acceptance and merge evidence before Sync or Archive.

  [PR #2963](https://github.com/Asymmetric-al/core/pull/2963) merged into `develop` on 2026-12-04 at [`c8676c65a`](https://github.com/Asymmetric-al/core/commit/c8676c65a63106fea264a3b6b55f0260aa6191a1). The required `ci-gate`, `e2e-smoke-gate`, `migrate` and `smoke` checks passed on reviewed head `c2eb742f1`. Independent verification covered the full change and all three lifecycle scenarios. [CI](https://github.com/Asymmetric-al/core/actions/runs/47219252232) · [Integration](https://github.com/Asymmetric-al/core/actions/runs/47219251948)
