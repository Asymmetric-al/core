## Functions added by AL-2973 (the dispatch outcome command, issue 3013)

| Function                                                                                                   | Security | EXECUTE grantees (exact)               |
| ---------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.record_workflow_dispatch_outcome(uuid, uuid, boolean, text[], text, text, integer, boolean)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.record_workflow_dispatch_outcome(uuid, boolean, text[], text, text, integer, boolean)`             | INVOKER  | `postgres` (owner), `service_role`     |

`20270130010000_al2973_dispatch_outcome_command.sql` adds the command the live
dispatch ledger records the outcome of a send with. The guard function enters
the request's organization as a worker, requires `READ COMMITTED`, locks the
request row, and in that one transaction counts the attempt (or preserves the
already-counted attempt when `p_attempt_already_counted` is true after an
inbound-resume start fence) and writes the outcome: an acceptance on a request
that is pending, failed or dead-lettered, a refusal on one that is pending or
failed. A request in any other status is returned as found and nothing is
written. The wrapper reads the request's organization from the request alone
and answers `unknown_anchor` when there is none. The migration revokes
`PUBLIC`, `anon`, `authenticated` and `service_role` by name before granting.

One table grant changes. The guard's `UPDATE` on
`public.workflow_dispatch_requests`, table-wide since `20261123030300`, becomes
`UPDATE` of `status`, `dispatch_attempts`, `next_attempt_at`,
`lease_expires_at`, `last_error_code`, `last_error_message`, `event_ids`,
`dispatched_at`, `dead_letter_at` and `updated_at`: the columns this command
and the three lease commands of `20261123030300` write. Its `SELECT`, its
`tenant_guard_isolation` policy, and the seven-column `INSERT` granted by
WP3c-2a (`20270114010000`) are unchanged, and it holds no `DELETE` there.
