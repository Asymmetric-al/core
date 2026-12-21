# Coordinating delivery to develop

This is a manual trial for an intensive period of parallel submissions.
One coordinator handles the shared line. Agents can keep developing,
reviewing and fixing problems in parallel. No script here writes to GitHub,
admits a PR, retries a job or changes a spending limit on the coordinator's
behalf. The [existing readiness rules](ai/rules/general.md) still apply.

## Start a shift

1. Check the current [development rules](https://github.com/Asymmetric-al/core/settings/rules)
   and [required checks](ci.md). Confirm the queue, eight Actions results,
   resolved conversations and three simultaneous candidate builds are still
   configured. Check Team usage, standard runner availability and billing.
   Keep the organization stops on Actions, Packages, Git LFS and Codespaces.
   Monitor seats and other subscriptions separately.
2. From the root of a trusted checkout, run
   `node scripts/ci/delivery-snapshot.mjs` with authenticated GitHub CLI
   read access. Keep output in a private location outside Git. Run again if
   the list or the tip of `develop` changed during pagination. The
   PR's recorded base (`prBase`) can differ from that tip (`develop`).
   Neither identifies the exact tested combination on its own. Never feed
   this report into a merge command.
3. Reconcile open work against the handoff record below. The snapshot
   reports `githubActive`, counting each PR with a queue entry or active
   PR check once. Add admitted revisions waiting for review or for jobs
   to appear, without counting any PR twice. Only the shared register
   can tell you how many places are occupied. A running optional job
   still consumes capacity. Continue review when only optional work
   remains. Account separately for jobs
   on superseded heads, branch pushes and other repositories.

The report checks the current PR head, Actions application, triggering
event and workflow path. A missing, ambiguous, cancelled, skipped or
truncated result requires investigation. A partial retry needs manual
attempt reconciliation. `rollupComplete` means all reported check records
fit in the snapshot and the commit matched. It says nothing about whether
all required jobs ran. Even eight successes require a fresh inspection of
the base, tested commit, workflow runs, attempts, prerequisites, conflicts,
reviews and open discussions immediately before a decision.

## Place work and retain its history

Keep one private shared register. Use one row per revision and append
events rather than overwriting the original ready time. A PR author may be
the shared account for many agents. Record the actual person or agent
responsible for the next action.

| Record   | Fields to keep                                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Intake   | Issue or outcome, owner, branch, PR when opened, original ready time in UTC, scope, risk, reason for priority                                                |
| Claim    | Current head and base, coordinator, claim expiry, admitted time, state, blocker, next action and next check                                                  |
| Evidence | Event, run ID and attempt, tested commit, first direct result, first actionable failure, verdicts and timestamps                                             |
| Review   | Recommended class and reason, independent reader and class, protected effect, reviewer minutes, bot coverage, accepted fixes, rebuttals and follow-up pushes |
| Landing  | Queue entries, group commit and replacements, actual merge time, branch verdict, corrections at seven and thirty days                                        |

Use one writer per revision. Before transferring an expired claim, read
live state and the previous owner's last action. If an operation's outcome
is unknown, reconcile it before considering another. Never infer a ready
time from PR creation. Keep unknown times unknown.

- **Intake.** Timestamp readiness before throttling. Opening a draft or
  pushing to an existing PR starts work. Grandfather healthy running and
  queued entries. Never eject them to meet a target. Prioritize incidents
  and work that unblocks other issues, then the oldest eligible change.
  Avoid overlapping high-risk areas. Do not jump the queue for convenience.
- **Flow.** Start with four active changes through landing, counting
  existing admissions even while under review. While a line exists, start
  at most one every ten minutes. Start an isolated ready change immediately.
  If starts are slow, try twelve to fourteen minutes. Keep blocked work
  visible when returning it to its owner. Release its place once active
  checks stop. Corrections retain the original ready time.
- **Growth.** For each window of ten comparable landings, measure the
  90th percentile of job wait from prerequisites satisfied to actual
  execution. Separate approval and workflow locks. After two consecutive
  windows below five minutes, consider five active if capacity is available
  and no missing evidence or unexplained failure remains. Six requires
  another trial and a substantial line. Hold at five to ten minutes. Step
  down after two windows over ten minutes or when overall waiting grows.
  If usable capacity falls near twenty jobs under sustained demand, try
  two or three active and investigate other usage.
- **Review.** Start with local evidence while the remote tests run. For
  each bot, record reviewed, quota, error, skipped or unknown on that
  revision. Follow the [review rules](ai/rules/review-bots.md). Batch
  accepted feedback with test repairs. A material late finding always gets
  an owner. A silent tool supplies no reason to downgrade risk.

## Recover an interrupted submission

| Observation                                               | Next action                                                                                                                                                                                                                 |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Conflict or overlapping change to protected policy inputs | Reconcile the branch under the base refresh rules. Reclassify on the new revision.                                                                                                                                          |
| Missing workflow or context                               | Check the event, trigger, repository, permissions, paths, latest attempt and expected job names immediately. A rerun cannot create a never-triggered workflow.                                                              |
| Cancelled or superseded                                   | Identify its replacement. Confirm owner, current head and base, active runs, queue ownership and continued intent. Never bulk restart cancelled jobs.                                                                       |
| Failure                                                   | Diagnose the first failed prerequisite. Fix a real assertion. One supervised retry of the smallest supported set may follow a verified infrastructure fault. Assign a repeated failure for diagnosis.                       |
| Queued                                                    | Observe the actual current group. Check progress at 60 minutes, project completion at 90, and notify the coordinator at 110. Measure from group creation, not entry into the waiting line. Investigate silence immediately. |
| Rebuilt or merged                                         | Link the replacement to its predecessor. An earlier success cannot clear a new group. Confirm the actual landing and follow the development push through completion.                                                        |

Keep the 120-minute response setting. Pause new admissions on missing proof,
repeated timeouts, an unowned red development branch or unexpected charges.
Check [GitHub's rerun rules](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)
before any authorized retry. It keeps the original revision and actor's
permissions. A green badge on a different event cannot repair the old run.

## Compare the trials

### Giving report

Run **Program balance trial** manually on trusted `develop` in a quiet
window. Choose `logging` with shuffle off. It runs the entire existing
third group twice on separate, newly seeded databases at the same revision.
Only the control sets `CORE_GIVING_LOG_CONTROL=1` to request LOG. Do not
set it in ordinary jobs. Record the byte count in each job summary and
the duration of GitHub's service cleanup step separately. The byte count
is taken before cleanup. It does not measure GitHub's log transfer time.

The two candidate test transactions send nested plans to the client at NOTICE.
The database service must filter that level. Preserve analysis, actual
rows, loops, buffers, forced-index controls and per-call attribution
through role reset. In isolated local rehearsals alternate the order of
the two versions. Observe the client to compare normalized result sets,
statement counts and nested scans for each of the 50 calls. Test a
missing plan deliberately. Repeat this proof if the fixture changes.

Then compare five paired hosted jobs on the same image and inputs.
The jobs can overlap. The hosted receipts compare registered cases and
outcomes. They cannot establish per-call equivalence by themselves.
Record log bytes and the time to stop the service separately. Keep plan
dumps out of reports.
Require no lost proof, at least 90% less service output and typical
cleanup under one minute before crediting savings. Restore LOG on a
discrepancy. Leave the production database untouched.

### Program database assignment

Only after logging parity, select `balance` in the same workflow.
One manual run compares current
and proposed assignments at the same commit, with three simultaneous
machines at most. Each group owns a fresh disposable database. A failed
or cancelled round must be investigated and repeated in full. Use the
shuffle input for a separate order-dependence rehearsal. Nothing in
the trial replaces a required migration job.

Compare file and case identities, outcomes, skip counts, migrations and
lock errors. Match registered cases against required runs as well. A case
that never registers in either trial can escape the comparison. Review
every intentional skip. Record the slowest serial test step and total job time for
each layout separately. Require ten paired rounds including financial,
permission, rollback and ordinary application work. Reject any unexplained
difference. To propose a switch require a 25% lower median slowest step,
no slower 90th percentile and under 10% extra total program compute.
If the comparison fails, stop dispatching it and keep the current groups.

### Base UI examples

The advisory **Browser evidence** job is off by default. When required
jobs start promptly and the coordinator has room for the trial, set the
repository variable `CORE_BROWSER_PILOT` to `1`. Clear it or set it to
`0` to stop new trials. Do not enable it during backlog recovery. In the
100 first-parent merges ending at `871a7254a8`, 93 selected the full
harness, seven were unrelated and none selected a subset. Treat this as
extra work until measured otherwise.

While enabled, the job examines the actual PR test merge
or queue group against its event base. It selects mapped examples,
expands uncertain changes to the full harness and reports unrelated
changes separately. Review the summary and artifact for discovered,
selected, executed, passed, skipped, failed, retried and missing cases.
An interrupted attempt or unexplained skip gives no proof. The harness
uses demonstrations. Retain real-app browser coverage and changed-screen
proof. Investigate material regressions even though the job is advisory.

Use the missionary profile Save tab order and support dialog focus
restoration as controls. At the pilot baseline these two specs discover
24 cases, with 14 expected passes and ten intentional mobile exclusions.
Verify that restoring each old defect fails for the expected reason.
Review at least twenty relevant revisions including shared styles, a
mobile-only case, a deletion, a rename and a combined queue change.
Return to manual proof on any lost coverage or longer required job waits.
A runner stopped before it uploads evidence counts as missing proof.
Do not make this a required
result without a separate decision.

### Local type checking

An ordinary push that changes central TypeScript files requests the root
compiler task explicitly alongside affected workspaces. A workspace-only
query once missed an error in a central test when it selected zero tasks.
Keep the explicit request even when no workspace changed.

To compare results on a planned push, prefix it with
`CORE_TYPECHECK_PILOT=1`. When the fast profile explicitly requests
`//#typecheck:programs`, it also saves a private Turbo summary and runs
`bun run typecheck:programs` directly. Either command can stop that push.
Unset the variable to return to one command. Do not repeat the preflight
to collect data. Stage reruns are diagnostic only.

Count twenty representative successful fast pushes tagged
`graph: "explicit-root"` separately from earlier two-command observations.
Compare cold and warm runs, central-only and mixed changes, and separately
verify that a deliberate central type error fails. Only `executed` confirms
that the graph ran the same compiler task as the direct check. A cache hit
is `cached`. Investigate `unverified`, including a missing root result.
The reported `preflightMs` includes the trial's extra `directMs`.
`probeMs` measures the subsequent plan comparison. Neither is a saving
on ordinary pushes. Require equal diagnostics and at least 30 seconds or
15% median savings in a matched comparison before proposing a further
default change.

## Decide whether to continue

Compare fifty similar outcomes per period by scope, risk, backlog and
available capacity. Record first ready to merge, first direct result,
first actionable failure, total machine-minutes including displaced jobs,
the median and slowest tenth, blocked and unfinished work, reverts and
seven-day corrections. Compare accepted outcomes per working week,
counting related PRs once. Do not add overlapping waits.

Target 20% less typical end-to-end time with no worsening of the slowest
tenth or correction rate. Check whether accepted weekly output rises by
25%. Hold on inconclusive samples. Stop the affected trial, restore its
last proven behavior and recheck affected revisions on a lost test,
material regression, permission or financial mismatch or unexpected
charge. Leave post-merge checks, production and factory publication intact.
