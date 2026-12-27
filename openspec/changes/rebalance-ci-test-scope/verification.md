# What changed after #4065

In the sample through 27 December 2026, the six unit jobs finished sooner, but the last of
the eight required checks still took about 26 minutes. More jobs would
repeat setup. First look at the work in the fourth database job and at the
separate migration that the server startup check waits for.

## Time and machine use

Compare first-parent commits on `develop`, inclusive. The 101 from
`a251e6fd87` through `077d8a32f4` ran the previous layout. The 93 from
[`712c4d92f2`](https://github.com/Asymmetric-al/core/pull/4065) through
`579c221e26` ran the new one. All eight required checks succeeded on each
commit in its own merge group. This sample excludes failed candidates and
time in line before GitHub created the workflows. Test inventories and
machine demand changed over the period.

Each pair shows the previous and new medians in seconds. Within each merge
group, measure the longest job from start to finish, add job durations for
machine use, and measure elapsed time separately from workflow creation.
Start delay ends when the last job in the set starts. For unit tests it
begins when lint and type checking have both finished. For mail and database
jobs it begins at workflow creation. It includes scheduling overhead.

| Jobs                      |   Longest job | Start delay | Machine seconds | Elapsed to gate |
| ------------------------- | ------------: | ----------: | --------------: | --------------: |
| Unit, 3 to 6              |     693 → 447 |     78 → 66 |   1,844 → 2,074 |     1,142 → 785 |
| Mail, 3 to 5              | 1,222 → 1,071 |     17 → 22 |   3,294 → 4,147 |   1,254 → 1,217 |
| Program databases, 4 to 6 | 1,350 → 1,268 |     30 → 22 |   4,517 → 5,463 |   1,419 → 1,522 |

The last column includes other work required by `ci-gate`, the last of
the three Supabase checks, or `e2e-smoke-gate`, respectively. From the
earliest of the four workflow starts to the last required result, the
median went from **1,449 to 1,552 seconds**. The smoke gate was last on
81 of 93 new commits. Its last prerequisite was a program job on 46,
`smoke` on 29 and `migrate-release` on six.

Compare the [original estimates](design.md) with the observed runs.

- **Unit (§2).** The model used 742.5 seconds for the slowest of three
  and predicted 415.8 for six. It predicted 2,101 machine seconds for six,
  close to the observed 2,074.
- **Mail (§11).** Including the main Supabase job and the mail gate, total
  machine time went from 4,109 to 4,918 seconds. Applying the original
  simultaneous-start calculation to the actual jobs gives 1,225 to 1,075
  seconds, above the 868 predicted for the new layout.
- **Databases (§12).** The forecast for six was 788 seconds for the longest
  job and 4,568 for the mean total. Actual mean total rose from 4,483 to
  5,492 seconds. In the 14 merges immediately before and 14 starting with
  #4065, the median longest program **test step** fell from 1,230 to 839.5
  seconds. The median longest wait from job creation to start rose from
  99.5 to 587 seconds in that smaller window.

The workload changed again at [#4079](https://github.com/Asymmetric-al/core/pull/4079).
From there to the end of the sample, job 4 finished last among the six on
51 of 52 commits. Its median duration rose from 938 seconds in the first
41 six-job merges to 1,486 in those 52. Seven new `settle-message-*` suites
ran serially there. Their reported file durations totalled 289 seconds
on the [last job](https://github.com/Asymmetric-al/core/actions/runs/52115837253/job/161149129245).
Moving them would also lengthen the receiving job. These times alone cannot
predict how much sooner a merge would finish.

## What ran

- **Previous layout.** [CI](https://github.com/Asymmetric-al/core/actions/runs/51967781075/job/160688812341)
  recorded unit success after jobs 1–3 took 589, 570 and 579 seconds.
  The [smoke gate](https://github.com/Asymmetric-al/core/actions/runs/51967780938/job/160686587100)
  recorded success for all four program jobs.
- **[PR #3953](https://github.com/Asymmetric-al/core/pull/3953).**
  [CI](https://github.com/Asymmetric-al/core/actions/runs/52114689323/job/161146657782)
  recorded deferred unit and acceptance tests. All [mail jobs](https://github.com/Asymmetric-al/core/actions/runs/52114689225)
  and their gate, and all [six program jobs and smoke gate](https://github.com/Asymmetric-al/core/actions/runs/52114689341)
  skipped. [Instant navigation](https://github.com/Asymmetric-al/core/actions/runs/52114689341/job/161145465664)
  ran both the donor guards and staff idle checks in a 331-second job.
- **Same change in the queue.** [CI](https://github.com/Asymmetric-al/core/actions/runs/52115837360/job/161153292550)
  read unit success after jobs 1–6 took 351, 325, 447, 341, 314 and 254
  seconds. The five mail jobs overlapped for 660 seconds. The
  [mail gate](https://github.com/Asymmetric-al/core/actions/runs/52115837339/job/161156244776)
  reported all four B results, with A separately required. The
  [smoke gate](https://github.com/Asymmetric-al/core/actions/runs/52115837253/job/161157889047)
  reported all six program successes. Browser smoke started one second
  before migrations and took 271 seconds. Server startup waited for the
  1,283-second migration job and took another 91 seconds. The gate
  finished 1,392 seconds after workflow creation.
