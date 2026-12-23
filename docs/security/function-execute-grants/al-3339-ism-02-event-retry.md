## Functions added or replaced by AL-3339 (ISM-02, retry of dead-lettered recurring and account events)

| Function                                                                                                 | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.resolve_parked_provider_work(uuid, text, uuid, integer, text, text, boolean, uuid, jsonb)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.parked_work_page(uuid, timestamp with time zone, uuid, integer)`                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.provider_event_recovery(uuid, text, boolean, text, jsonb)`                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.claim_provider_event(uuid, uuid, integer)`                                                 | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.apply_account_event(uuid, uuid, integer, jsonb)`                                           | DEFINER  | `tenant_guard` (owner), `service_role`  |

`20270311060000_al3339_parked_recurring_account_event_retry.sql` adds
`private.provider_event_recovery` and preserves the existing grants on the
four replaced functions. The parked page and retry command use the same
eligibility check. The worker claim checks the binding and mode again before
permitting a test-mode read. Account closure and obsolete updates on a
disconnected binding need no snapshot. Paid renewals that need a payments
read remain unresolved without access. The page uses the partial index
`stripe_connect_events_dead_letter_page` built concurrently by
`20270311050000_al3339_dead_letter_event_page_index.sql`.
