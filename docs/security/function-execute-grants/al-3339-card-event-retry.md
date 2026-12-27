## Functions replaced by AL-3339 (card event retry)

| Function                                                                  | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.provider_event_recovery(uuid, text, boolean, text, jsonb)`       | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.parked_work_page(uuid, timestamp with time zone, uuid, integer)` | INVOKER  | `postgres` (owner), `tenant_guard` |

`20270320020000_al3339_card_event_retry.sql` adds `payment_method.updated` and
`payment_method.automatically_updated` to both functions, so staff can list and
retry a dead-lettered card update. Signatures, owners and grants do not change.
