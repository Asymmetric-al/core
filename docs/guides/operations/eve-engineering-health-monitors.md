# Eve Engineering Health Monitors

Issue #435 installs the first engineering-health monitor set. It does not turn
the monitors on. Every default row is `enabled = false`, `paused = true`, and
has destination `none`; the global Eve release switch also remains off.

## Exact monitor set

1. CI failures
2. Stale pull requests
3. Failing Eve/evaluation workflows
4. Dependabot and code-scanning alerts
5. Pull requests that touch protected-area rules
6. GitHub API budget/rate-limit pressure

Product-opportunity, customer, donor, payment, fundraising, and arbitrary
repository scanning are not registered and fail schema/database validation.

## Runtime flow

The root schedule `engineering-health` fires every five minutes in UTC on a
production Eve host. It ensures the disabled defaults exist and atomically
claims only due rows that an operator has separately enabled and unpaused.
Development does not fire cron automatically; use Eve's dev-only schedule
dispatch route for local iteration.

The sweep needs two server-only values: `EVE_GITHUB_TENANT_ID` and
`EVE_GITHUB_INSTALLATION_ID`, the numeric installation ID of the GitHub App.
Without a valid value for both it stops with "Eve engineering monitor runtime
configuration is unavailable."

For each claim, the runtime:

1. establishes a tenant-scoped service session owned by
   `eve-monitor-scheduler`;
2. rechecks current governance, config policy version, and the active-runs
   switch;
3. consumes the hard `engineering.monitor.collect` budget;
4. reads only the minimum GitHub evidence for that monitor;
5. validates freshness and writes or updates a stable safe finding;
6. rechecks GitHub governance and budget before an optional #430 comment or
   #431 issue; and
7. records run, finding, dedupe, downstream, and audit outcomes before
   releasing the lease.

## Reading a successful run

Each list source returns one sample of up to `threshold.maxItems` records. The
defaults request 25 completed runs for CI or evals and 50 open PRs or alerts
per source, with a maximum of 100. A missing signal may have fallen outside
that sample. Its absence does not resolve a finding.

For each sampled PR, the protected-area monitor reads changed files in pages
of 100. Every file still present must link to the sampled head in GitHub’s
`contents_url`. This catches an intervening force-push even if the head
returns to its original commit and the file count stays the same.

GitHub links deleted files to a revision where they still existed. If any
nonempty page contains only deletions and the PR has a protected match,
Eve checks the complete filename set against a comparison of the sampled
base and head commits. [GitHub limits comparison results to 300 files](https://docs.github.com/en/rest/commits/commits#compare-two-commits).
If the comparison cannot confirm the full set, Eve withholds the finding.
Pages with a head reference still use the normal pagination limit.

After a protected match or a multipage read, Eve verifies the PR head again
and checks the changed-file count against the number of distinct filenames.

A configured PR comment checks for its marker in pages of 100. Eve reuses a
marker only when GitHub identifies the author as the Eve bot account. If the
marker's author is unknown and no verified match turns up, Eve withholds the
post. After reading multiple comment pages, Eve rechecks the PR head before
posting a new comment.

Eve withholds incomplete file evidence. If a comment check detects that
the PR head changed, Eve records `stale_revision` and skips both the comment
and the notification for that finding. If only the comment history is
incomplete, the saved finding remains eligible for notification.

Other verified findings still proceed when a PR's files, details or
comparison are missing (404 or 410) or GitHub explicitly denies the app
access to that resource. As with malformed entries, changed revisions or
30 full pages without proof of completion, Eve marks the run incomplete and
retries without advancing its checkpoint. Authentication failures, rate
limits, other 403 responses and service errors still stop the sample.

## Operator response

- Use the `active_runs` kill switch to stop monitor execution globally.
- Use `github_actions` or `production_writes` to stop downstream follow-up.
  Eve reads the switches again right before it posts a comment or creates an
  issue, after it has searched the earlier ones. If it finds a stop, or cannot
  read the state, it sends nothing and records a `blocked` audit event. A
  request that has already passed this read can still reach GitHub.
- Keep a monitor paused when its evidence source is degraded or noisy.
- Treat policy-version mismatch as a required config review, not as something
  the runtime may auto-update.
- Inspect safe status in Mission Control. Raw logs and protected content remain
  at their source and are referenced only by a GitHub URL.

## Verification

- `eve info` must list the `engineering-health` schedule with no diagnostics.
- `eve build` must include the five-minute schedule.
- Unit coverage must prove all six collectors, stale/cross-scope rejection,
  dedupe/reopen behavior, release and pause suppression, downstream
  composition, and migration grants/constraints.
- Supabase migration verification must confirm service-only RPC execution and
  that all inserted default configs are disabled, paused, and destinationless.
