# Tasks

A task is checked only with its evidence. Whole suites are CI's; local runs are
the focused ones each task names. Sections 2 to 5 are the first pull request,
section 6 the second, section 7 the third.

## 1. Evidence and plan

- [x] 1.1 Read the upstream skills, documents, source and open issues at 0.0.1 and Core's authority, test, CI, lint and skill systems; verify by the research record cited in design.md.
- [x] 1.2 Run the compatibility experiment in a Linux clone (install, laws, gap check in five layouts, file naming, typecheck, lint with the plugin, toolchain verifiers); verify by the table in design.md.
- [x] 1.3 Create this change and verify with `bun run openspec -- validate adopt-tanstack-oracles --strict` and `bun run verify:openspec-deltas`.
- [x] 1.4 Have the plan challenged by readers who start from the request and the repository, not from this design; verify by their findings and the disposition of each, recorded in the first pull request.

## 2. Tooling

- [x] 2.1 Add the three exact pins and the lockfile entries; verify with `bun run verify:bun-lock-drift` and `bun run verify:workspace-contract`.
- [x] 2.2 Add `vitest.oracle.shared.mts`, the `packages/api` and `packages/auth` oracle configurations and the `.oracle-gaps-*` ignore entries; verify that the unit run lists no oracle file and that each oracle configuration lists only oracle files.
- [x] 2.3 Write failing unit tests for the gap gate, one per condition of design D7, from recorded `results.json` shapes, including an omitted source, a skipped baseline test, a nondeterministic test and a listed survivor that became a crash; verify they fail before the gate exists.
- [x] 2.4 Implement `scripts/oracles/gaps.mjs`; verify its unit tests pass and that it fails on a real run with an unlisted gap.
- [x] 2.5 Write failing unit tests for the structure check (missing path, proposed-only path, missing heading, unbound contract section, ADR not accepted, owner decision with no record, quote not found, quote found across a re-wrapped and emphasized clause, missing companion, companion that omits a named part, bad ledger entry) and verify they fail before the check exists.
- [x] 2.6 Implement `scripts/oracles/verify.mjs` with `--list` and the changed-source lines for a diff; verify its unit tests pass.
- [x] 2.7 Implement `scripts/oracles/run.mjs` (fixed seed, `--explore`, workspace filter, Core replay line); verify by unit tests of its invocation and by two runs printing the same seed.
- [x] 2.8 Make a law fail on purpose in a scratch copy and run the printed Core replay line; verify it reproduces the same failure, then discard the copy.
- [x] 2.9 Add the root scripts `test:oracles`, `oracles:gaps` and `verify:oracles`; verify each runs from the root.
- [x] 2.10 Add the narrowed lint preset to the shared ESLint base and the suppression guard; verify a planted raw `fc.assert` in an oracle file fails lint and that the three existing files named `oracle` lint as before.
- [x] 2.11 Teach `scripts/verify/tests-naming-changes.mjs` that an oracle file naming a changed file is printed with its command; verify by its unit tests and by `--run` for a change in each workspace.

## 3. Pilot oracle: money units

- [x] 3.1 Write the laws from ADR-0208 with their quotes, the model, histories, driver, check and calibrations; verify `bun run test:oracles` passes and each calibration is rejected under its law.
- [x] 3.2 Run the gap gate and close each gap by a history, an observation or a law the ADR states; record the rest in the oracle's ledger with class, reason and outcome; verify the gate passes and prints the ledger count.
- [x] 3.3 Write the companion file; verify with `bun run verify:oracles`.

## 4. The other oracles, laws that hold today

- [x] 4.1 Gift processing-fee quote: laws from ADR-0118 with rounding as an allowed set; gap closure; companion; verify as 3.1 to 3.3.
- [x] 4.2 Capability grants: laws from ADR-0210 and the accepted identity and boundary text; no law on the refund holders; gap closure; companion; verify as 3.1 to 3.3.
- [x] 4.3 Contribution effective values: the original-unchanged law and the later-correction law over creation times a millisecond or more apart; gap closure; companion; verify as 3.1 to 3.3.
- [x] 4.4 Workflow dispatch ledger: the in-memory table that refuses unknown query chains, the state model, the laws that hold today; gap closure; companion; verify as 3.1 to 3.3.
- [x] 4.5 File the findings, disagreements and owner questions of design D12 as issues and link them from the ledgers and companions; verify every `owner-question` entry names an issue.
- [x] 4.6 Review each oracle with the installed review skill by a reader who starts from the cited requirement; evaluate the findings with the installed evaluation skill; verify by the ledger of findings in the pull request.

## 5. CI

- [x] 5.1 Add the `test:oracles` step to `acceptance-tests`, the matching full-profile preflight stage and `verify:oracles` to `integrity` and the preflight verifiers; update the tests that pin the stage order and count; verify with the pin tests named by `node scripts/verify/tests-naming-changes.mjs --run`.
- [x] 5.2 Add `.github/workflows/oracles.yml` (advisory, read-only, SHA-pinned actions, no secrets, the weekly `--explore` run with its seeds in the job summary); verify the workflow-convention tests, the Node and Bun version guards and the self-hosted-runner guard pass with it present.
- [x] 5.3 Update `docs/ci.md` (commands, the local-check lookup for oracle files, the step and the workflow); verify with `bunx vitest run tests/unit/docs` and the preflight contract test.
- [x] 5.4 Run on Linux: the tests added or changed, `node scripts/verify/tests-naming-changes.mjs --run`, `bun run test:oracles`, `bun run oracles:gaps`, `bun run verify:oracles`, `bun run openspec:validate`, `bun run verify:openspec-deltas`, lint and typecheck of `@asym/api`, `@asym/auth` and `@asym/eslint-config`, then `bun run ci:preflight -- --fast`. Run at `8a507ef3c`, and again at `7dbd21b94` after three rounds of review changed the oracles, the gap gate and the structure check: every step passed.
- [x] 5.5 Run `bun run test:oracles` once on native Windows and record the result. Windows 11, Bun 1.4.3, Node 24.22.3, at `8a507ef3c`: 802 and 292 tests passed in 28 seconds.
- [x] 5.6 Open the pull request with the evidence blocks (law, reach, calibration, gaps, limits) per oracle, the review-class note and what was not exercised; observe its first runs on GitHub and record their durations. Pull request #3002. First runs, at `ac614061d` and `e20ac2454`: the advisory `gaps` job took 2 minutes 45 seconds and 3 minutes 19 seconds (the gap step itself 2 minutes 41 seconds on the second), `explore` was skipped as it runs on the schedule only, the `Run the oracle laws` step of `acceptance-tests` took 4 seconds and the structure step of `integrity` 1 second.

## 6. Guidance (second pull request, no product code)

- [ ] 6.1 Write `docs/ai/rules/oracles.md` and add the routing row to `AGENTS.md`; verify with `bunx vitest run tests/unit/docs`.
- [ ] 6.2 Edit `docs/ai/rules/testing.md`, `docs/ai/rules/openspec.md`, `docs/ai/rules/openspec-guardian.md`, `docs/ai/rules/async-qa-foreman.md` and `openspec/config.yaml` as design D11 lists; verify with `bunx vitest run tests/unit/docs` and `bun run openspec:validate`.
- [ ] 6.3 Write the failing drift test `tests/unit/docs/oracles-skill.test.ts`, then add the `oracles` skill, its audit record, catalog entry and maintenance-log entry; run `bun run skills:sync`; verify with `bun run skills:verify`, `bunx vitest run tests/unit/docs` and by the test failing when the skill's list is altered.
- [ ] 6.4 Verify that the pull request changes no product application code and no database file.

## 7. Repairs, oracle first (third pull request)

- [x] 7.1 Effective values: add the read-order law with corrections stored in one millisecond and at one instant; show it failing on unchanged production and keep the smallest history as a fixed case. With the unrepaired fold and its two callers, 20 law tests fail (13 under `contribution.effective.read-order-independent`, 5 under `latest-correction-wins`, 2 under `changed-fields-match`) and 12 example tests. The law folds every rotation of a history and its reverse, and a constructed history writes three amounts at one instant alike. Measured at `cd18a6b1b`. A fourth review showed that the one fixed case then kept, an amount and a fund corrected in either order, also passes the unrepaired fold. A second fixed case, two amounts recorded a microsecond apart in one millisecond, fails on it; with it the unrepaired fold fails 21 law tests (14, 5 and 2) at `cd1603f69`.
- [x] 7.2 Order corrections by creation time at full precision and then id, as the receipt reader does; verify the oracle passes, the existing example tests pass, the original comparator as a mutant is rejected, and the gap gate passes. The fold, the keyed-retry decision and the rebuilt receipt share one order (ADR-CD-0035). 893 law tests and 144 example tests pass. A fold that keeps the middle of a three-way tie fails 3 law tests; a keyed retry ordered by id alone, or by millisecond and then id, passes the laws and fails 2 example tests each, because that caller is outside what the oracle owns. Gap gate: 409 judged, 303 noticed, 106 listed, 0 unlisted. Measured at `cd18a6b1b`.
- [x] 7.3 Dispatch ledger: add the law that every accepted send is recorded on its row, with the history of a dead-lettered key requested again; show it failing on unchanged production and keep the history as a fixed case. That fixed history stays, and the law requires only that a send the provider accepted be recorded: a version that declines the send passes, because whether a dead-lettered key may be requested again is open (#2980). A constructed history adds a send in flight while a second writer refuses and parks the row. With the unrepaired outcome write, 24 law tests fail (19 under `workflow.ledger.records-acceptance`, 5 under `recovers-eligible-requests`) and 12 example tests. Measured at `cd18a6b1b`.
- [x] 7.4 Record an accepted send on a dead-lettered row; verify the oracle passes, the existing ledger tests pass, the original update as a mutant is rejected, and the gap gate passes. The outcome write is guarded on the attempt count it read, rereads and writes again up to five times, and records an acceptance on a dead-lettered row. A write that does not record it fails 19 law tests; one with no count guard fails 5. Nine other wrong versions of the retry write pass the laws and fail example tests on the same table, which runs one writer at a time. The gap gate passes as in 7.2. Measured at `cd18a6b1b`. Since `cd1603f69` the oracle's second writer also lands under each outcome write, and a refused send returns its row after five guarded writes and never throws for contention. There the unrepaired outcome write fails 30 law tests (21 under `records-acceptance`, 5 under `recovers-eligible-requests`, 2 each under `records-intent` and `deduplicates-handoffs`) and 18 example tests, and of nineteen wrong versions of the retry write eight fail a law, nine fail example tests only, and two that decline a send on a dead-lettered key pass by design (#2980). A fifth review showed an accepted send left unrecorded when the count it reread had not moved although the row was one it could write. Since `46782630b` a send stops early only on a row that is delivered, or parked for a refusal, and otherwise writes again on the count it read. There the unrepaired outcome write fails 31 law tests (22, 5, 2 and 2) and 21 example tests, and of thirty-one wrong versions of the outcome write thirteen fail a law, sixteen fail example tests only, and the same two pass by design.
- [x] 7.5 Workflow envelope: state the prohibited-payload law without its signed-URL exception for a key that names one; show it failing on unchanged production and keep the history as a fixed case. With the unrepaired validator, 9 law tests fail (5 under `workflow.ledger.rejects-prohibited-payload`, 4 under `sends-recorded-envelope`) and 1 example test. Measured at `cd18a6b1b`.
- [x] 7.6 Add the signed-URL key family to the envelope validator; verify the oracle passes, the existing envelope tests pass with a new example, the original pattern as a mutant is rejected, and the gap gate passes. The validator reads a key as words. Without the check 9 law tests fail; five narrower or wider matchers fail between 5 and 30 law tests; three (capitals not split, any signing word refused, a pair written as one word) pass the laws and fail the new examples. Key names only: inspecting values is the open half of #2998. The gap gate passes as in 7.2. Measured at `cd18a6b1b`.
- [x] 7.7 Open the pull request with red and green runs for each repair and the owner questions on resending a dead-lettered key and on inspecting context values. Pull request #3008; the questions are #2980 and #2998. Its first review comment was right: a refused send threw when another sender delivered or parked the row under its fifth write. Fixed test first in `e6a720dca`. A third independent review then found that the last write of an accepted send could lower the attempt count and that `signedURLv2` passed the validator; both fixed test first in `7bce4d313`, where 893 law tests pass and the gap gate reads 412 judged, 304 noticed, 108 listed, 0 unlisted. The same review found an accepted send unrecorded on a row a claim moved to `processing`, which is not changed here (#3010). A fourth independent review found that a refused send still threw when the attempt count moved under five of its writes, so the Resend webhook answered 503 for an inbound event it had stored; that the early return added after the third review dropped an accepted send on a row a claim held for a moment; that one example required a send on an already parked key (#2980); and that the last write's delivery time and a plain locator key were held by no test. All fixed test first in `cd1603f69`, where 916 law tests and 179 example tests in nine files pass and the gap gate reads 412 judged, 305 noticed, 107 listed, 0 unlisted. It also found that staff see an attachment retry in progress after its handoff was parked, which is the same on the base branch and is recorded as #3012. A fifth independent review found no wrong behavior it rated P0 and six weaknesses: the unrecorded acceptance described in 7.4, in two schedules; an attempt that is not counted when a send loses five count races, which stays a stated limit and is recorded as #3013; four gap entries whose class did not fit design D7; three wrong versions that passed every test; two untrue statements in the pull request description; and three in the companion. Fixed test first in `46782630b`, where 917 law tests and 187 example tests in nine files pass and the gap gate reads 410 judged, 304 noticed, 106 listed, 0 unlisted.

## 8. Handback

- [ ] 8.1 Required checks green on the exact head of each pull request, read from GitHub.
- [ ] 8.2 Report what was implemented, what each oracle establishes and does not, how each check was shown to reject a wrong answer, what passed, and what stays open.

## Follow-up (not in this change)

- Promote the gap workflow to a required check when the owner rules (design Q3).
- Contribution action authorization oracle; donor-visible money projections after it.
- A single-agent fallback overlay for the vendored `code-review` skill.
- Send the upstream maintainers the discrepancies found between the setup skill and the code, and the work-budget accounting of design D7.
- Give the routine run a second distinct seed (design D6) and re-audit each gap ledger under it.
