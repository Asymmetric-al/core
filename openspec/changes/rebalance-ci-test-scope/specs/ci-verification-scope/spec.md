## Purpose

Decide where and how often CI runs each kind of test and verifier, so every
test that guards `develop` still runs before a change reaches it while
pull requests stop paying for duplicate work and wait less for the unit
tests.

## ADDED Requirements

### Requirement: Acceptance tests run once per CI run

The acceptance directory SHALL run in the dedicated, fork-safe acceptance job
and SHALL NOT run again in the unit-test job. The acceptance job SHALL fail
when no acceptance test executes. A unit-test invocation given test filters
SHALL run the files the test runner's own filter matching selects, acceptance
files included, and options SHALL NOT bring the acceptance directory back.

#### Scenario: A pull request runs the unit and acceptance jobs

- **WHEN** CI runs the unit-test job and the acceptance job for one commit
- **THEN** each acceptance test file runs in the acceptance job and not again
  in the unit-test job
- **AND** an acceptance failure does not turn the unit-test job red

#### Scenario: Real-database acceptance files

- **WHEN** CI Integration's `migrate` job runs against its migrated database
- **THEN** the real-database acceptance files still run there as well, as
  they did before this change

#### Scenario: Someone runs an acceptance file through the unit runner

- **WHEN** a person or agent runs the unit-test command with a test filter
  that the test runner matches to acceptance files, such as a path inside the
  acceptance directory, a fragment of one or a file name
- **THEN** exactly the acceptance tests the test runner matches run

#### Scenario: An option is not a filter

- **WHEN** the unit-test command is given only options, such as a test-name
  pattern or a shard, or a path after the option terminator
- **THEN** no acceptance file runs in that invocation

#### Scenario: The acceptance job collects nothing

- **WHEN** the acceptance job collects no files or executes no test
- **THEN** the job fails

### Requirement: Each change runs the long tests once before it merges

A same-repository pull request that does not target `production` SHALL run
only the fast checks, the build its change calls for, the unit tests that name
a file it changed and the non-required reports. The merge queue SHALL run every long test that a required check
stands for on the commit that lands, and a failure there SHALL stop the merge. The owner decided this on 2026-12-22 (AL-3450).

#### Scenario: A same-repository pull request into develop

- **WHEN** CI runs for the pull request
- **THEN** the long test jobs are skipped and `ci-gate` passes only when every
  fast check passed
- **AND** `ci-gate` fails when only one of the unit and acceptance jobs was
  skipped, or either failed

#### Scenario: The pull request joins the merge queue

- **WHEN** GitHub tests the queued commit
- **THEN** every required check runs its work, and a skipped test job fails
  `ci-gate`

### Requirement: A pull request passes the tests that name its changes before it joins the queue

A pull request that defers the long tests SHALL run the tests it changed,
every root unit test and oracle file that names a file it changed, and, when it
changes app or package source, a browser spec, a script, a test or a workflow,
the tests that scan all of them.
`ci-gate` SHALL fail unless they succeeded. The search SHALL be the one authors
run locally. The merge queue SHALL still run every test.

#### Scenario: A change breaks a test that names it

- **WHEN** a pull request into `develop` changes a file and a unit test that
  names the file fails
- **THEN** `ci-gate` fails on the pull request, which cannot join the queue

#### Scenario: The whole suites run anyway

- **WHEN** CI runs in the merge queue, on a push to `production`, by hand or
  for a pull request into `production`
- **THEN** the job is skipped and `ci-gate` requires the whole suites instead

### Requirement: A change to the database passes a short database check before it joins the queue

A pull request that defers the long tests and changes a database or Payload
migration, the seed or a real-database suite SHALL build the database as the merge queue does and run
the real-database suites it edits and the suites that read the whole schema.
`ci-gate` SHALL fail unless they succeeded. A change that edits more suites
than a short check takes, or a suite too slow for one, SHALL leave those suites
to the merge queue. The merge queue SHALL still run every suite.

#### Scenario: A migration adds a function that a schema-wide suite does not list

- **WHEN** a pull request into `develop` adds the function and does not update
  the suite's list
- **THEN** `ci-gate` fails on the pull request, which cannot join the queue

#### Scenario: A change leaves the database alone

- **WHEN** a pull request changes no migration, seed or real-database suite
- **THEN** no database starts and `ci-gate` accepts the skipped job

#### Scenario: The change cannot be read

- **WHEN** CI cannot compare the pull request with its base
- **THEN** the short database check runs the suites that read the whole schema

### Requirement: A change to Web Studio passes its browser tests before it joins the queue

A pull request that defers the long tests and changes a file that the Web
Studio browser tests depend on SHALL run the CMS suite and the Web Studio
tenant suite, in one job that prepares and runs them as the full browser job
does. `ci-gate` SHALL fail unless they succeeded. The merge queue SHALL NOT run
that job. The full browser job on `develop` SHALL still run both suites after
every merge.

#### Scenario: A pull request changes Web Studio

- **WHEN** a pull request into `develop` changes Web Studio, the CMS code it
  uses, the specs or how the job starts its servers
- **THEN** both suites run, the second also when the first fails, and `ci-gate`
  fails unless both pass

#### Scenario: A pull request leaves Web Studio alone

- **WHEN** a pull request changes none of those files
- **THEN** the job is skipped and `ci-gate` accepts that

#### Scenario: CI cannot tell what changed

- **WHEN** CI cannot compare the pull request with its base, or the comparison
  names no file
- **THEN** both suites run

#### Scenario: A change breaks Web Studio through code it shares

- **WHEN** a change to code that Web Studio shares with other screens breaks one
  of these tests, and the pull request changed no file they are listed for
- **THEN** the push to `develop` still runs both suites and reports the failure

### Requirement: Only same-repository pull requests outside production defer the long tests

The deferral SHALL be a job condition, never a trigger filter, so every
required check still reports. Pushes to `production`, manual runs, pull
requests into `production` and fork pull requests SHALL NOT defer the long
tests.

#### Scenario: A pull request into production

- **WHEN** CI runs for the pull request
- **THEN** every long test job runs, because `production` has no merge queue

#### Scenario: A pull request is moved onto production from another base

- **WHEN** its base changes to `production` with no new commit
- **THEN** `release-source-gate` does not report, so the pull request stays
  blocked until it is reopened or updated and its long tests run

### Requirement: A push to develop does not repeat the merge queue

A push to `develop` SHALL NOT start `ci.yml`, `local-supabase.yml` or
`api-contract.yml`, which the merge queue ran on the same commit. They SHALL
have no trigger for that push, never a job that skips on it, because GitHub
counts a skipped check as a pass. The push SHALL still run CI Integration and
the oracle gap check and update the Shadscan tracking issue. The owner
approved this on 2026-12-22 (AL-3537).

#### Scenario: A commit lands on develop

- **WHEN** the merge queue pushes a commit to `develop`
- **THEN** those three workflows report no new check on it, passing or skipped

#### Scenario: Someone is about to turn the merge queue off

- **WHEN** the steps in `docs/ci.md` to turn the queue off are followed
- **THEN** the push triggers for `develop` are restored before the queue stops

### Requirement: A landed commit without the merge queue's proof is tested

A check on each push to `develop` SHALL pass only when every check `develop`
requires succeeded in the merge queue on the pushed commit. When a result is
missing or cannot be read it SHALL ask again a few times, a short wait apart,
before it decides.
Otherwise it SHALL fail and start the three workflows that the push leaves out
on `develop`. The check SHALL NOT wait for, or be cancelled by, another push.

#### Scenario: The merge queue lands a commit

- **WHEN** the queue's commit is pushed to `develop` and every required check
  succeeded on it in the queue
- **THEN** the check passes and starts no other workflow

#### Scenario: A commit reaches develop without the queue's proof

- **WHEN** a required check is missing, failed, skipped or cancelled in the
  queue's runs on the pushed commit, or there is no such run
- **THEN** the check fails, names the checks that are not proved and starts
  the three workflows on `develop`

#### Scenario: GitHub lists a finished run late

- **WHEN** the queue's runs succeeded but GitHub does not list one yet when the
  check first asks, and lists it within a minute
- **THEN** the check passes and starts no other workflow

#### Scenario: Pushes follow each other closely

- **WHEN** a commit lands while the Shadscan report of an earlier push is
  still running
- **THEN** the check runs on it at once, and neither push loses its result

#### Scenario: One read fails

- **WHEN** GitHub does not answer the check once, and answers within a minute
  that every required check succeeded
- **THEN** the check passes and starts no other workflow

#### Scenario: GitHub does not answer

- **WHEN** the queue's results cannot be read in any of the tries
- **THEN** the check fails and starts the three workflows on `develop`

### Requirement: A full browser failure on develop is not hidden

The full browser suite runs on `develop` only on a push. Its failure there
SHALL fail the CI Integration run.

#### Scenario: The full browser suite fails after a merge

- **WHEN** `test-e2e` fails on a push to `develop`
- **THEN** the CI Integration run of that push fails, and no merge is blocked

### Requirement: A failure on develop reaches a person

On an hourly timer and at each push to `develop`, CI SHALL report, in one
shared GitHub issue, each run that this repository started on `develop` by a
push, a schedule or by hand, that failed or could not start, and that is not
reported yet. It SHALL look back three days. The alert SHALL run no repository
code, SHALL write nothing but issues, and SHALL say nothing about a cancelled
run or a pull request.

#### Scenario: The first failure

- **WHEN** a run on `develop` failed and the issue does not exist
- **THEN** the alert opens it and adds a comment that mentions the owner and
  names the workflow, the commit and the run

#### Scenario: A later failure

- **WHEN** another run on `develop` failed and the issue exists, open or closed
- **THEN** the alert leaves it open with one new comment that lists only the
  failures it did not list before, and opens no second issue

#### Scenario: GitHub does not start the timer

- **WHEN** a run on `develop` failed, the timer has not started since, and
  another commit lands
- **THEN** that push starts the alert, which reports the failed run

#### Scenario: Someone outside the repository interferes

- **WHEN** a fork's pull request from a branch named `develop` fails, or a
  stranger writes a failed run's address in the issue
- **THEN** the alert does not report the pull request, and still reports the run

#### Scenario: Nothing new failed

- **WHEN** the issue already lists every failed run
- **THEN** the alert writes nothing, and a closed issue stays closed

### Requirement: Every unit test runs before every merge, in shards

The unit-test job SHALL run every unit test file outside the acceptance
directory on every event that runs the long tests, whatever the change is. It SHALL split them
across parallel shards by the test runner's own shard assignment, so that
together the shards run each of those files exactly once. The CI gate SHALL
pass only when every shard succeeded. No required status check SHALL be renamed.

#### Scenario: A pull request changes only documents

- **WHEN** the merge queue tests a pull request that changes only
  documentation
- **THEN** the unit-test job runs every unit test file outside the acceptance
  directory, as it does for a push to `production`

#### Scenario: The shards of one run

- **WHEN** the unit-test job runs its shards for one commit
- **THEN** each unit test file outside the acceptance directory runs in
  exactly one shard
- **AND** no acceptance file runs in any shard

### Requirement: The merge queue learns of a failure early

The unit-test shards SHALL start only after lint and the type check succeed. In the
merge queue a failing shard SHALL cancel the others, so the changes queued
behind it restart sooner. On every other event it SHALL NOT.

#### Scenario: One shard fails outside the merge queue

- **WHEN** one shard fails on a push to `production`, a manual run or a pull
  request into `production`
- **THEN** the other shards still run to completion and report their own
  failures
- **AND** the CI gate fails

#### Scenario: One shard fails in the merge queue

- **WHEN** one shard fails for a queued commit
- **THEN** the other shards are cancelled, and the CI gate fails when the other
  jobs it needs have finished

#### Scenario: Lint or the type check fails

- **WHEN** lint or the type check fails for a queued commit
- **THEN** no shard starts and the CI gate fails without waiting for one

### Requirement: Required integration checks run in parallel where independent

The required browser smoke job SHALL start without waiting for the dev-server
boot check, because it applies its own migrations and seed and starts its own
servers. Required check names SHALL NOT change and no required job SHALL be
removed. The browser smoke gate SHALL keep failing closed and blaming the
first non-success in dependency order.

#### Scenario: A pull request runs CI Integration

- **WHEN** CI Integration runs in the merge queue
- **THEN** the browser smoke job starts alongside `migrate`
- **AND** `smoke` still waits for `migrate`
- **AND** `e2e-smoke-gate` still needs and reads `migrate`, `smoke` and the
  browser smoke job

#### Scenario: Migrations are broken

- **WHEN** `migrate` fails
- **THEN** `e2e-smoke-gate` fails and reports `migrate` as the root cause even
  if the browser smoke job also failed

### Requirement: The mail journeys run in parallel behind unchanged required checks

The browser journeys on the local mail stack SHALL be divided between parallel
jobs so that each configured spec runs in exactly one of them.
`local-supabase-auth-mail-b` SHALL remain a required check by that name and
SHALL succeed only when every job it stands for succeeded.

#### Scenario: Every part succeeds

- **WHEN** the merge queue runs the jobs behind `local-supabase-auth-mail-b` and
  each succeeds
- **THEN** `local-supabase-auth-mail-b` succeeds

#### Scenario: A part does not succeed

- **WHEN** one of those jobs failed, was cancelled or was skipped in the merge
  queue
- **THEN** `local-supabase-auth-mail-b` fails and names that job

#### Scenario: A new spec has no job

- **WHEN** a spec is added to the mail configuration and to no job, or to two
- **THEN** a unit test fails and names the spec

### Requirement: CI enforces the design-system configuration

The required lint job SHALL run the design-system configuration verifier, so
the exact `base-maia` configuration is enforced on every pull request and
push, not only by a local hook that can be skipped.

#### Scenario: A pull request changes the shared UI configuration

- **WHEN** a pull request breaks the design-system configuration
- **THEN** the lint job fails and `ci-gate` fails

### Requirement: Failed CI builds print prerender diagnostics

When a requested CI build fails, CI SHALL rebuild the failing app once with
Next.js prerender debugging so its log shows unminified errors for every
failing route. The diagnostic build SHALL run only after a failure, only in
GitHub CI, and SHALL never be the build command a deployment uses.

#### Scenario: A requested app build fails in CI

- **WHEN** the CI build job fails while compiling an app
- **THEN** a failure-only step rebuilds that app with prerender debugging
- **AND** the build job still fails

#### Scenario: A build succeeds or runs on Vercel

- **WHEN** the CI build succeeds, or Vercel runs the app's build command
- **THEN** no build uses prerender debugging
