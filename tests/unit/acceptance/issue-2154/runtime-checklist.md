# Issue #2154 — runtime acceptance checklist (not automated)

Spec: [rev 1 comment](https://github.com/Asymmetric-al/core/issues/2154#issuecomment-6357332711) (approved with D1a and D2a in [this comment](https://github.com/Asymmetric-al/core/issues/2154#issuecomment-6357392859)); clarified by [addendum 1](https://github.com/Asymmetric-al/core/issues/2154#issuecomment-6357644363).

> 2026-11-18: #2706 retired the criterion 6 scope check; criterion 6 is now the review step below.
>
> 2026-12-22: #3537 retired the opt-in checks for criteria 1 (PR body) and 5 (second sync), which no CI job ran, and the copy of `bun run skills:verify`, which the `integrity` job runs.

## Done criterion 6 (review)

- [ ] The PR's changed files (`git diff --name-only --no-renames <base>...<head>`, as the retired scope check ran it, so a moved file shows as a deleted path and an added path and both are checked) are only under `docs/ai/**`, `docs/agents/**`, `.agents/**`, `.claude/**`, `.cursor/**`, or are `tests/unit/scripts/factory-startup-guidance.contract.test.ts` ([addendum 2](https://github.com/Asymmetric-al/core/issues/2154#issuecomment-6357881867)); nothing under `docs/guides/**` or `openspec/**` changes (#2199).

## Done criterion 7

- [ ] Every required CI check on the PR head SHA is green, including the skill-mirror integrity checks.

## Not checked (D2a)

- The OpenSpec scenario at `openspec/changes/add-six-agent-codex-factory/specs/agent-instruction-system/spec.md:42` stays out of this PR and is tracked in #2199. The criterion 6 review step confirms that the PR changes nothing under `openspec/**`.

## Not automated (addendum 1 item 3)

- [ ] `docs/ai/skills/triage/AGENT-BRIEF.md:122` (example brief) is reworded from "closed with a `wontfix` label" to closing with a comment. It is In-scope work, not a done criterion.

## How the automated tests read the spec

`docs.acceptance.test.ts` covers criteria 1 to 4. `bun run skills:verify` in the `integrity` job covers criterion 5.

- Criterion 1 ([addendum 1](https://github.com/Asymmetric-al/core/issues/2154#issuecomment-6357644363) item 1): a line that names a retired role needs `Ready` or a historical or compatibility marker on the same line or the next one.
- Criterion 2: photo credits and font names are the only mentions of David that are allowed.
- Criterion 4 (addendum 1 item 2): both label tables carry the full D1a mapping. The `factory:*` rules may sit in either `docs/agents` file. [Addendum 2](https://github.com/Asymmetric-al/core/issues/2154#issuecomment-6357881867) item 5 accepts the wording "one category role and one state role".
