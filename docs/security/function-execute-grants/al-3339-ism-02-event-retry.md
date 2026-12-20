## Functions replaced by AL-3339 (ISM-02, retry of dead-lettered recurring and account events)

| Function                                                                                                 | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.resolve_parked_provider_work(uuid, text, uuid, integer, text, text, boolean, uuid, jsonb)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.parked_work_page(uuid, timestamp with time zone, uuid, integer)`                                | INVOKER  | `postgres` (owner), `tenant_guard`      |

`20270264020000_al3339_parked_recurring_account_event_retry.sql` edits both
bodies in place through `CREATE OR REPLACE`, which keeps their owners, modes and
access lists; the migration grants and revokes no `EXECUTE`. Parked work lists,
and a staff retry requeues, a dead-lettered test-mode invoice or subscription
event of the types `recurring_due_work` applies and an account event that
`money_due_work` applies. The retry is otherwise unchanged. The page reads the
new partial index `stripe_connect_events_dead_letter_page` built concurrently by
`20270264010000_al3339_dead_letter_event_page_index.sql`.
