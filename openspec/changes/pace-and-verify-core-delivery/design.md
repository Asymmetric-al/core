# Design

## Context

The standard hosted job ceiling is shared. A pull request, its proposed
merge and a development push each fan out across many machines. A queue
entry can be rebuilt after another entry leaves. Check names alone cannot
prove the triggering event or the tested revision.

## Goals / Non-Goals

Reduce time from ready to landed while preserving all required work. No
autonomous queue writer, paid machines, release changes, reduction in
post-merge checking or new review subscription. The existing changes
`rebalance-ci-test-scope`, `size-local-checks-and-reviews-by-risk`,
`make-core-ci-hosted` and `support-factory-merge-queue` retain their scope.

## Decisions

1. Keep a manual intake record outside Git. Reconcile it against an
   authenticated, paginated read. Leave existing entries in order, begin
   with four active changes and space starts under pressure. A snapshot
   can direct attention but cannot authorize a retry or merge.
2. Send nested query explanations to the test, preserving evidence for
   every call. Limit logging changes to the test transaction. Compare
   the two logging levels on the complete third group before comparing
   existing and candidate groupings on fresh databases at one commit.
   No fixture sharing, parallel mutation of the same database or access
   to a hosted product database.
3. Keep browser proof advisory and opt in only with available capacity.
   Inspect the changed range for both submitted
   work and combined candidates. Retain the owning harness and broaden on
   uncertainty. For mobile navigation assert the destination of every Tab
   after focus wraps, allowing the component to complete its transition.
   Existing browser obligations continue independently.
4. Evaluate the compiler on the fast path only. Preserve the root-only
   fallback for tests outside workspaces. Track decisions by protected
   effect and collect review feedback together. Preserve independent review.

## Risks / Trade-offs

Pacing can hide a growing backlog. Count waiting, blocked and superseded
work as well as successful landings. Reducing output can hide a missing
plan. Retain negative controls, compare semantic evidence and restore the
old level on disagreement. Test order can mask shared state. Compare case
identities and failures, including skipped cases. Extra jobs can delay
required work. Limit comparisons and stop if capacity or cost suffers.

## Rollout and rollback

Keep separate controls for each trial. Run focused local verification,
then measure matched live rounds before promotion. Revert one increment at
a time and recheck any affected revision. Leave production, development
pushes, queue ordering and the existing required contexts in force.
