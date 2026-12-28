# Tasks

## 1. Intake and recovery

- [x] 1.1 Record a fresh Team, budget, queue and protected-check baseline.
- [x] 1.2 Test and implement the read-only work list and recovery procedure.
- [x] 1.3 Document how to batch feedback, retain independent review and measure outcomes.

## 2. Isolated trials

- [x] 2.1 Prove per-call plan capture and reduce duplicate giving report logs.
- [x] 2.2 Test separate logging and database group comparisons without changing required assignments.
- [x] 2.3 Add opt-in advisory browser evidence, verify selection and execution, and check mobile focus through each wrap.
- [x] 2.4 Evaluate the local compiler path with a central-only negative control.

## 3. Verification and promotion

- [x] 3.1 Verify scoped tests, pins, formatting, lint, OpenSpec and independent review.
- [x] 3.2 Confirm cleanup savings from required runs (531 seconds to 11, 28 jobs) in place of five hosted trial rounds.
- [x] 3.3 Regroup the program databases, match files and cases against a recent `develop` run, and retire the hosted trial.
      The [develop push](https://github.com/Asymmetric-al/core/actions/runs/50935651829) and
      [#3471](https://github.com/Asymmetric-al/core/actions/runs/50951537529) matched on
      all 334 file paths and per-file case and skip counts (4,920 passed, 334 skipped).
      The test files were byte-identical at `8ae79cdbc3`, `110a245116` and the
      [landed commit](https://github.com/Asymmetric-al/core/commit/4aac3ab8830f5c594aa59ca0fb88422c210a3211).
      Logs did not list every case name. Commit `69b0910ecd` removed the trial workflow.
      The [queue gate](https://github.com/Asymmetric-al/core/actions/runs/50997317316/job/157455888544)
      recorded all three new groups passing on 22 December.
- [x] 3.4 Close the local compiler sample, since required CI repeats the root check. Leave browser evidence off and outside this rollout.
- [x] 3.5 Compare delivery times read from GitHub, with unfinished work included and capacity changes kept apart, and check landed changes for seven days.
      Closed at 151.6 hours (6 days, 7 hours, 36 minutes after the 22 December 07:38:24 UTC cutover) on owner approval on 28 December 2026.
      Four separate windows across the 14-day GitHub sample ending 28 December at 15:14 UTC:
      before higher capacity (169.1 h: 96 merged PRs, 13.6/day, 167.8 min median final queue wait across 32 timed PRs, 64.0 min median passing queue integration across 61 runs, 38.9 h open-to-landed median with unfinished work included);
      higher capacity before pilot (6.8 h: 19 merged, 67.3/day, 107.0 min queue wait across 19, 39.6 min integration across 18, 4.4 h open-to-landed median);
      pilot (8.5 h: 22 merged, 61.9/day, 68.2 min queue wait across 22, 49.2 min integration across 26, 16.5 h open-to-landed median);
      and direct cutover through 28 December 15:14 UTC (151.6 h: 641 merged PRs, 101.5/day, 607 first-parent commits on `develop` including #3529, 98.8 min queue wait across 628 timed PRs, 23.8 min integration across 925 runs, 5.7 h open-to-landed median across 533 opened non-draft PRs with 522 landed).
      Zero rollout reverts and zero unresolved failures traced to database-neighbour state; the only explicit revert since 21 December 23:06 UTC was unrelated (`9f227d16ee`).
      December GitHub Actions usage reported $3,957.46 gross and $0.00 net across 155 rows through 28 December 07:51 UTC (billing can lag).
- [x] 3.6 Record the protected PR and queue results, landing and follow-up verdict before closure.
      On [#3529](https://github.com/Asymmetric-al/core/pull/3529), which included #3471,
      [ci-gate passed](https://github.com/Asymmetric-al/core/actions/runs/50968726666)
      and the seven deferred checks reported skipped. All eight succeeded on
      `4aac3ab883` in the queue
      ([CI](https://github.com/Asymmetric-al/core/actions/runs/50997317443),
      [integration](https://github.com/Asymmetric-al/core/actions/runs/50997317316),
      [Supabase](https://github.com/Asymmetric-al/core/actions/runs/50997317274),
      [API](https://github.com/Asymmetric-al/core/actions/runs/50997317284)).
      Latest `develop` tip at closeout ([#4138](https://github.com/Asymmetric-al/core/commit/aca2153d456b59a4c151b4de59af36db2a2ec726))
      also passed all eight required checks in the queue
      ([CI](https://github.com/Asymmetric-al/core/actions/runs/52318353154),
      [integration](https://github.com/Asymmetric-al/core/actions/runs/52318353284),
      [Supabase](https://github.com/Asymmetric-al/core/actions/runs/52318352783),
      [API](https://github.com/Asymmetric-al/core/actions/runs/52318352807))
      and passed [queue-proof](https://github.com/Asymmetric-al/core/actions/runs/52322887919) on push.
      Follow-up verdict: keep all required checks, queue-only long suites and the current shard layouts; pause further splitting until `migrate-program-4` (median 23.4–24.8 min, finishing last among the six program database jobs on 143 of 147 passing queue runs from 27 December 02:00 to 28 December 15:14 UTC) and `migrate` + `smoke` are rebalanced or sped up.
