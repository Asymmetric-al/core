## AL-2671 FR71 and FR72 (findings FR-71 and FR-72) gifts awaiting review per fund, and handed-off workflow runs

| Function                                            | Security | EXECUTE grantees (exact)            |
| --------------------------------------------------- | -------- | ----------------------------------- |
| `public.staff_organization_funds_awaiting_review()` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.staff_workflow_run_summaries()`             | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270317010000_al2671_funds_awaiting_review_and_handed_off_runs.sql`
adds two staff readers. Neither takes an argument: each reads the organization
`authz.current_tenant_id()` resolves for the request's assignment and filters
every tenant table it joins by it. `anon`, `service_role` and `PUBLIC` are
revoked.

`public.staff_organization_funds_awaiting_review()` answers, for each active
organization fund, how many line-based gifts await review, their exact cents to
that fund and their currencies, in one statement and as one `jsonb` value. The
caller must pass `authz.staff_read()` and hold `admin.reports.view`. It is a
definer because `authenticated` holds no `SELECT` on `staged_gifts.currency` or
`staged_gifts.intake_format`, and no column grant changes.

`public.staff_workflow_run_summaries()` is
`public.admin_workflow_run_summaries()` with one more state: a dispatched run
whose outcome no Core record tells is `handed_off`, not `processing`. The caller
must hold `admin.dashboard.access`, as before.
`public.admin_workflow_run_summaries()` keeps its definition and grants for the
running release, which refuses an answer holding a state it does not know; a
later contract migration drops it.
