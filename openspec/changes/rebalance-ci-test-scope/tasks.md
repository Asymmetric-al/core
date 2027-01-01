# Tasks

## 1. Planning and authority

- [x] 1.1 Record the owner's 2026-11-18 step-3 ruling and the `instant-nav`
      reply verbatim in `proposal.md` (Authority).
- [x] 1.2 Measure before timings from `gh` run data and record them in
      `design.md`.
- [x] 1.3 `bun run openspec -- validate rebalance-ci-test-scope --strict` and
      `bun run verify:openspec-deltas` pass.

## 2. Acceptance runs once

- [x] 2.1 Red first: unit-runner tests expect `--exclude tests/unit/acceptance/**`
      by default on every platform, and no exclusion when an argument names
      acceptance files. (7 failed before the implementation.)
- [x] 2.2 Add the exclusion in `scripts/verify/unit-tests.mjs`; keep the
      acceptance job and its "no tests executed" guard unchanged.
- [x] 2.3 List the files each job executes before and after; the only
      difference is the acceptance directory leaving `test-unit`. (Push to
      `develop` and `merge_group`: 1,567 files before; after, 1,433 in
      `test-unit` plus 134 in `acceptance-tests`; none missing, none extra,
      none run twice.)

## 3. Unit tests in shards

- [x] 3.1 Red first: a develop pull request whose real diff is documents only
      must pass Vitest no exclusion but the acceptance directory. (The
      factory-test selection excluded 70 files.) Remove the selection, its
      analysis, its derived full-run triggers and their tests; rename what
      remains to `scripts/verify/instant-navigation-scope.mjs`.
- [x] 3.2 Choose the shard count from per-file times in three develop logs
      (`design.md` §2): three.
- [x] 3.3 Red first: workflow tests for the `test-unit` matrix
      (`fail-fast: false`, the `--shard` run line, a coverage artifact per
      shard), and a test that the shards, as Vitest assigns them, run the
      unsharded `test:unit` list exactly once each. (5 failed before the
      matrix.) Then shard `test-unit` in `ci.yml`.
- [x] 3.4 List the files each job executes for a push to `develop`, a
      `merge_group` run and a develop pull request: 1,567 before; 1,433 in
      `test-unit` (478, 478 and 477 per shard) plus 134 in
      `acceptance-tests`; none missing, extra or run twice.
- [x] 3.5 AL-3450. Require six numbered `test-unit` shards. The assertion
      failed on the three-shard matrix. With six, Vitest assigned 394 files
      to each shard, covering all 2,364 unit files exactly once and leaving
      800 acceptance files separate. The dependency, queue-only fail-fast
      and gate tests passed. See `design.md` §2 for the runner tradeoff.
- [x] 3.6 For the unit timing check in 8.4, use a successful merge group
      with six shards. Compare the slowest job, total runner time and
      runner wait with the three-shard baseline in `design.md` §2.
      See the [timing comparison](verification.md#time-and-machine-use).

## 4. Required integration path

- [x] 4.1 Red first: workflow tests expect `test-e2e-smoke` to have no
      `needs`, `smoke` to keep `needs: migrate`, and the gates unchanged.
- [x] 4.2 Remove `needs: smoke` from `test-e2e-smoke`.
- [x] 4.3 Run the required-checks guard and every test that reads
      `ci-integration.yml`.

### Run the client inventory alongside integrity checks (AL-3934)

- [x] 4.4 Reuse the format runner for the full Supabase client inventory,
      keeping both jobs mandatory and the fast pre-push profile unchanged.
      Check that the inventory runs exactly once and blocks on failure.

## 5. `verify:shadcn-config` in CI

- [x] 5.1 Red first: a workflow test expects the step in the `lint` job.
- [x] 5.2 Add the step.

## 6. Next.js agent-guide items

- [x] 6.1 Red first: `ci-build.mjs` tests for recording a failed app build in
      GitHub Actions, for the debug-prerender command, and for refusing to run
      on Vercel or outside GitHub Actions; a workflow test for the
      `if: failure()` step in `build`.
- [x] 6.2 Implement the failure-only debug-prerender rebuild.
- [x] 6.3 Red first: selection tests for the instant-navigation inputs and
      workflow tests for the `instant-nav` trigger, its scope step, its full
      checkout and the absence of `continue-on-error`.
- [x] 6.4 Extend the `instant-nav` trigger and remove the dead
      `continue-on-error` expression.
- [x] 6.5 Correct the instant-navigation comment in
      `tests/unit/apps/next-config-instant-navigation.test.ts` (comment only).

## 7. Dev-server lock (conditional)

- [x] 7.1 On native Windows, start donor `next dev`, wait for
      `.next/dev/lock`, kill the process tree, start again without deleting
      the lock, and record whether the second start is blocked. (Not blocked;
      `design.md` §8.)
- [x] 7.2 Only if the second start is not blocked: red first, then stop
      `devServerCommand` deleting `.next/dev/lock` and limit
      `clearStaleNextLocks` to build locks outside `.next/dev`.

## 8. Documents and verification

- [x] 8.1 Update `docs/ci.md`, and `CONTRIBUTING.md`, `README.md` and
      `docs/ai/rules/testing.md` where they describe the changed placement.
      (`README.md` needed no change.)
- [x] 8.2 Run the changed and affected tests with at most two workers, the
      required-checks guard, and every test that reads the two workflows.
- [x] 8.3 Lint and format the touched files.
- [x] 8.4 After the pull request runs: confirm the three `test-unit` shard
      timings, that `ci-gate` reads the matrix result, and the CI Integration
      and `instant-nav` timings and logs on GitHub.
      See the [pull request and queue runs](verification.md#what-ran).
- [x] 8.5 Use sparse checkouts for the compilation plan and final gate. Keep
      the plan's full commit history and verify both policy commands with only
      the selected directories available (AL-3450).

## 9. Not in this change (reported for others)

- [ ] 9.1 Promote an axe spec only after a clean advisory run record (see
      `design.md` §4).
- [x] 9.2 Add an acceptance stage to the local preflight (pre-push
      workstream, `scripts/verify/ci-preflight.mjs`), and record that CI
      runs `verify:shadcn-config` in required lint.
- [x] 9.3 Add a one-line pointer to this change's supersession (`design.md`
      §7) at the top of `reduce-development-builds/design.md`, as
      `complete-repository-modernization` did for its own.
- [ ] 9.4 Amend the superseded clause itself in
      `reduce-development-builds/design.md` and its task 1.4, keeping the old
      wording as dated history (that change's owner).
- [ ] 9.5 Archive `reduce-development-builds` before this change.

## 10. Review fixes (review round 6, sections c1 and c2)

- [x] 10.1 Red first: the workflow test evaluates every `instant-nav` work
      step for each event and for the outputs `true`, `false` and missing; a
      CLI test runs the scope script as the job does with a temporary
      `GITHUB_OUTPUT`. Then make the production guards independent of the
      script and run on `develop` unless the output is exactly `false`.
- [x] 10.4 Red first: a non-ASCII donor path through real git, and
      NUL-separated reader output. Then read the instant-nav diff with `-z`.
- [x] 10.6 Red first: arguments that merely contain "acceptance" keep the
      exclusion. Then drop it only for a path inside `tests/unit/acceptance`.
      (Replaced by 11.2.)
- [x] 10.7 Red first: the debug-prerender rebuild must have its own timeout of
      at most half the build job budget. Then give it `timeout-minutes: 6`.
- [x] 10.8 Correct the two documents that still describe the serial
      integration chain (`docs/ai/repo-groundtruth.md`, the `docs/ci.md`
      `test-e2e` heading).
- [x] 10.9 Say the acceptance files run in the acceptance job and not again in
      the unit-test job (real-database files also run in `migrate`); record
      the explicit supersession of one `reduce-development-builds` clause and
      the archive order.
- [x] 10.10 Red first: outside CI the dev-server command checks the app's
      dev lock first, and a live server holding it fails the start with a
      message naming it and what to do; CI keeps the plain command. Then add
      `tests/e2e/dev-server-lock.mjs`.

## 11. Review round 8 fixes

- [x] 11.1 Red first: a changed file whose name holds a newline matches
      `apps/donor/**` (c2a.7). Then compile `**` to `[\s\S]*`.
- [x] 11.2 Red first: what Vitest selects through the runner for each filter
      form (a fragment, a directory name and a bare file name selected
      nothing; a path after `--` ran all 134 acceptance files). Then let
      Vitest's `parseCLI` decide whether the arguments carry filters (c2a.10).
- [x] 11.3 Red first: the decision step runs only on develop pull requests,
      and no `instant-nav` step swallows a failure. Then add its `if` and drop
      the `|| true` (c2b.1, c2b.2).
- [x] 11.4 Say that the guards depend on the decision step only on develop
      pull requests, where a failing step fails the job (c2b.1); that
      `instant-nav` feeds no `develop` required check (c2b.2); and that a test
      filter, not a named path, lifts the acceptance exclusion (c2b.4).
      Record the supersession on both sides (c2b.3).
- [x] 11.5 Run the required-checks guard of `retire-acceptance-byte-pins`
      against the final workflows, and every test that reads them.

## 12. The staff idle limit decision (AL-2671)

- [x] 12.1 Red first: selection tests that a changed file under Mission
      Control, each app's proxy, the idle reporter and its request reader,
      `packages/database/session-activity.ts`, `packages/auth`,
      `packages/api/src/auth`, the spec and its runner selects the staff idle
      limit spec, and that a donor or missionary screen does not; CLI tests
      that a Mission Control change writes `run=false` and `idle=true` and a
      donor change `run=true` and `idle=false`; workflow tests for every pair
      of outputs. (44 failed before the fix.) Then write `idle=` and gate the
      spec's step on it and the shared setup on either output.
- [x] 12.2 Record the second exception in the `development-build-policy`
      delta, `proposal.md`, `design.md` §7 with the minutes of each choice,
      `docs/ci.md` and `CONTRIBUTING.md`.

## 13. One full test per landed commit (AL-3537)

- [x] 13.1 Red first: `tests/unit/workflows/develop-landed.test.ts` runs the
      proof step against a stand-in GitHub: all eight green; one missing,
      failed, skipped, cancelled or unfinished; no queue run; another commit;
      more than a hundred jobs; a re-run; a failed read; a refused start. (26
      failed with no workflow; two still failed on the first version.) Then
      add `develop-landed.yml`.
- [x] 13.2 Remove the `develop` push trigger from `ci.yml`,
      `local-supabase.yml` and `api-contract.yml`, and update the six pinned
      cases that required it.
- [x] 13.3 Say in the runbook that the triggers go back before the queue is
      turned off, and describe the push in `docs/ci.md`.
- [x] 13.4 Give every push its own proof: move the concurrency group from the
      workflow to the Shadscan report, with a test that fails when a group on
      the workflow or on `queue-proof` comes back. Point the README badge at
      `develop-landed.yml`.
- [x] 13.5 Remove `continue-on-error` from `test-e2e`, and invert the two pins
      that required it.
- [x] 13.6 Add `develop-alert.yml`. `tests/unit/workflows/develop-alert.test.ts`
      runs it against a stand-in GitHub: a first failure, an open and a closed
      issue, nothing new, runs and comments it must ignore, and a failed read.
      Break each rule once; all 32 breaks fail a test.
- [ ] 13.7 After the merge, start `develop-alert.yml` by hand while a run of the
      last day has failed. Confirm that the issue opens, that its owner gets an
      email, and that a second start adds nothing.
- [x] 13.8 After the merge, confirm on GitHub that the first push to `develop`
      passes `queue-proof`, updates the Shadscan tracking issue and starts
      none of the three workflows.
- [x] 13.9 Red first: start `develop-alert.yml` at each push to `develop` too,
      because GitHub does not start the timer on time, and let it look back
      three days.

## 14. Broken changes stopped earlier (AL-3450)

- [x] 14.1 Red first: workflow tests for `affected-tests` (which events run it,
      its base, no way to wave it through), the gate's answer for each result,
      `fail-fast` per event and the shards' wait for `typecheck`; selector tests
      for `SOURCE_GUARDS`. Then change `ci.yml`, `ci-build-policy.mjs` and
      `tests-naming-changes.mjs`.
- [x] 14.2 Amend the pinned lists of `ci-gate`'s jobs (#2153, #2158, #2201,
      #2221) and update `docs/ci.md` and `docs/ai/rules/general.md`.
- [x] 14.3 After the merge, confirm on GitHub that a pull request runs
      `affected-tests`, that the queue skips it, and that the next failed shard
      in the queue cancels the others. Seen on 23 December 2026: queue runs
      51340531203, 51340125695 and 51338126316 each cancelled a second shard.
- [x] 14.4 Red first, from the review after the merge: the shards wait for
      `lint` as well; `ci-gate` accepts only a skipped or passed
      `affected-tests` beside the whole suites; the search finds a relative
      import from a folder further above the changed file; and the workflow
      tests pin the plan step and cover stacked pull requests.
- [x] 14.5 Red first: tests for which pull requests get `affected-database`,
      which suites it runs and in what order, its database against the queue's,
      and the gate's answer for each result. Then add the job, the script and
      the plan's answer, and amend the pinned lists of `ci-gate`'s jobs and of
      the jobs with permissions (#2153, #2158, #2201, #2221).
- [x] 14.6 After the merge, confirm on GitHub that a pull request with a
      migration runs `affected-database`, that one without skips it, and record
      its time. In the ten hours after the merge it ran on 78 of 98 finished
      pull request runs, with a median of 3.7 minutes, and stopped two changes
      that failed a suite they had edited. No queue run failed in a job of
      `ci-integration.yml`.
- [x] 14.7 Red first: leave `schema-fingerprint.realstack`, which took 12 of
      the longest run's 24 minutes, to the merge queue, so a change that edits
      it stays clear of the job's 30-minute limit.
- [x] 14.8 Red first: from 24 to 25 December 2026 twelve changes broke the
      queue themselves, and none had run the failing test on its pull request.
      Add the seven tests that scan the source, the browser specs or the schema
      and that would have stopped seven of the twelve.
- [x] 14.9 Red first: on 26 December 2026, up to 21:00 UTC, eight changes
      broke the queue themselves on a commit whose pull request checks had
      passed, and 43 of the 69 groups that failed did so with them. Add the
      four tests that scan the source, the repository or the schema and that
      would have stopped three of the eight.

## 15. The slow mail job split (AL-3450)

- [x] 15.1 Measure the minutes of each auth-mail spec over 16 spread and 6 slow
      queue runs per job and record them in `design.md` §11.
- [x] 15.2 Red first: each configured spec in exactly one mail job; the gate's
      condition, needs and answer for each result; and the new jobs in the pins
      of the setup steps, the runtime order and the queue rule. (13 failed
      before the split.) Then split `local-supabase-auth-mail-b` into two jobs
      and make the required name their gate.
- [x] 15.3 Update `docs/ci.md` and `docs/ai/rules/testing.md`.
- [x] 15.4 After the merge, confirm on GitHub that a pull request skips the two
      jobs and the gate, that a queue run starts both and the gate reads them,
      and record their times. Seen on 25 December 2026: normal pull requests
      skipped all five jobs (runs 51756636362 and 51758929748); across 15
      passing merge-queue runs after #3802, `local-supabase-auth-mail-b-1` took
      a median of 18.8 minutes (max 21.3), `-b-2` 20.1 (max 21.8), `-a` 19.0
      (max 19.9), and the gate passed after both halves.

### Five independent mail jobs (AL-3450)

- [x] 15.5 Compare the three current jobs with a five-job split using the
      per-spec timings in §11 and 14 recent passing merge groups. Include
      repeated setup, runner use and limits on the estimate.
- [x] 15.6 Extend the workflow tests first. Divide the specs across five fresh
      stacks, retain strict CMS coverage and require all four parts of the
      existing mail gate. Playwright discovery matched all 376 entries in 23
      specs. The gate script passed only the all-success case across all 256
      combinations of success, failure, cancellation and skip.
- [x] 15.7 Update the Local Supabase instructions in `docs/ci.md`.
- [x] 15.8 After merge, confirm the pull request skips, the five parallel
      jobs and the gate in GitHub. Compare elapsed time, runner wait and
      runner use against §11 before considering further splits.
      See the [mail jobs and gate](verification.md#what-ran).
- [x] 15.9 Split `b-3`, which lost its runner six times from 31 December 2026 to
      1 January 2027, into `b-3` and `b-5`. Pins first, then the workflow, the gate and
      `docs/ci.md`. The reasons are in `design.md` §11.
- [ ] 15.10 After the merge, compare the minutes of `b-3` and `b-5` in the next
      merge groups, and check that neither loses its runner.

## 16. The program database jobs split into four shards (AL-3450)

- [x] 16.1 Measure per-file medians across six passing merge-queue runs and
      whole-job durations across 15 passing merge-queue runs, and record them
      in `design.md` §12.
- [x] 16.2 Red first: update `PROGRAM_SHARDS`, `realstack-step.test.ts`,
      `migrate-every-failure.test.ts`, `tests-once-in-merge-queue.test.ts` and
      `required-ci-checks.test.ts` for four balanced shards (all four workflow
      test suites failed before editing `ci-integration.yml`), verify exact
      494-file parity, then add `migrate-program-4` and wire it into
      `e2e-smoke-gate`.
- [x] 16.3 Update `docs/ci.md` and
      `docs/guides/development/code-review-and-ownership.md`.
- [x] 16.4 After the merge, confirm on GitHub that a pull request skips all
      four program jobs and `e2e-smoke-gate`, that a queue run starts all four
      and `e2e-smoke-gate` reads them, and record their times. On 26 December
      2026 pull request run 51898343411 skipped all five. Queue run 51898266807
      took 13:56, 22:43, 20:42 and 20:37 for shards 1–4. Gate job 160463622311
      reported success for each.

### Six isolated databases (AL-3450)

- [x] 16.5 Compare six and eight shards against four using the merge queue's
      per-file times, setup costs, runner capacity and other required jobs.
- [x] 16.6 Pin each shard's inventory and gate behavior before changing the
      workflow. Compare Bash expansion with the previous assignments and disk.
      Five test files failed before the split and passed after it. All 513
      program files and all 545 real-database files had exactly one owner.
      After #3924 and #3930, verify the imports list suite on shard 3 and the
      create person suite on shard 1. All 515 program files and all 547
      real-database files have exactly one owner.
- [x] 16.7 After the merge, check the new jobs on a pull request and a merge
      group. Compare runner wait, test time, total usage and the last required
      result with the projection in §12.
      See the [database results](verification.md#time-and-machine-use).

## 17. Web Studio's browser tests before the queue (AL-3618)

- [x] 17.1 Red first: which pull requests ask for `affected-cms`, that its steps,
      services and environment equal those of `test-e2e`, its result for each
      failed step, and the gate's answer for each result. Then add the list, the
      plan's answer and the job, and amend the pinned lists of `ci-gate`'s jobs
      and of the jobs with permissions (#2153, #2158, #2201, #2221).
- [x] 17.2 Run the decision on the files of #3371 and #3731 (both ask for the
      job) and on the last 200 merges (32 ask), and record it in `design.md` §13.
- [x] 17.3 Red first: a late list, one failed read and only failed reads in
      `queue-proof`, and the imports that `windows-toolchain.yml` must start for.
- [x] 17.4 Update `docs/ci.md`, `docs/ai/rules/testing.md` and
      `docs/ai/rules/general.md`.
- [ ] 17.5 After the merge, confirm on GitHub that a pull request without a Web
      Studio change skips `affected-cms`, that the queue skips it, and record the
      job's median time.
