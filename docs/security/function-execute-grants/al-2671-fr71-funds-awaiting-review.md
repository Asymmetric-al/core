## AL-2671 FR71 (finding FR-71) gifts awaiting review per fund

| Function                                            | Security | EXECUTE grantees (exact)            |
| --------------------------------------------------- | -------- | ----------------------------------- |
| `public.staff_organization_funds_awaiting_review()` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270317010000_al2671_funds_awaiting_review.sql` adds one staff
reader. It takes no argument: it reads the organization
`authz.current_tenant_id()` resolves for the request's assignment and filters
every tenant table it joins by it. `anon`, `service_role` and `PUBLIC` are
revoked.

It answers, for each active organization fund, how many line-based gifts await
review, their exact cents to that fund and their currencies, in one statement
and as one `jsonb` value. The caller must pass `authz.staff_read()` and hold
`admin.reports.view`. It is a definer because `authenticated` holds no `SELECT`
on `staged_gifts.currency` or `staged_gifts.intake_format`, and no column grant
changes.
