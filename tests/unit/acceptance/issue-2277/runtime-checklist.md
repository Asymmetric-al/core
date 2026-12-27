# Issue #2277 — runtime acceptance checklist (not automated)

Spec: [final spec r1](https://github.com/Asymmetric-al/core/issues/2277#issuecomment-6386065652) (approved with all defaults), plus addendum 1 (separate ~1k test budget).

> 2026-12-22: #3537 retired the opt-in checks for criteria 9 (edited files), 10, 13 and 15, which no CI job ran, and the `issue-2183` tests.

## CI (criteria 10, 12, 14)

- [ ] `tests/unit/scripts/production-release.test.ts`, `production-source.test.ts`, `attribution-retirement.contract.test.ts` and `pre-push-guard.test.ts` pass unchanged.
- [ ] `tests/unit/acceptance/issue-2154/**`, `issue-2180/**` and `tests/unit/docs/openspec-modernization.test.ts` pass unchanged.
- [ ] `bun run test:unit` and `bun run ci:preflight` pass on the PR head.

## Post-merge (OQ3 maintainer)

- [ ] P1: `gh api repos/Asymmetric-al/core/labels/release-blocker --jq '.name,.color,.description'` prints `release-blocker`, `b60205` and the §2.4 description.
- [ ] P2: #2273 carries `release-blocker` and its "release block" paragraph is a one-line pointer to the label.
- [ ] P3: `bun run release:production -- --dry-run` from a clean `develop` refuses at pre-flight, lists #2273 and never reaches the preflight or the push.
