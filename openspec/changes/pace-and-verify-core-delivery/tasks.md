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
- [ ] 3.5 Compare delivery times read from GitHub, with unfinished work included and capacity changes kept apart, and check landed changes for seven days.
- [ ] 3.6 Record the protected PR and queue results, landing and follow-up verdict before closure.
      On [#3529](https://github.com/Asymmetric-al/core/pull/3529), which included #3471,
      [ci-gate passed](https://github.com/Asymmetric-al/core/actions/runs/50968726666)
      and the seven deferred checks reported skipped. All eight succeeded on
      `4aac3ab883` in the queue
      ([CI](https://github.com/Asymmetric-al/core/actions/runs/50997317443),
      [integration](https://github.com/Asymmetric-al/core/actions/runs/50997317316),
      [Supabase](https://github.com/Asymmetric-al/core/actions/runs/50997317274),
      [API](https://github.com/Asymmetric-al/core/actions/runs/50997317284)).
      The seven-day observation ends on 29 December 2026 at 07:38:24 UTC.
