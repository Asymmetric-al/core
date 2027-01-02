## AL-1221 Start Field Accounts

| Function                                                                             | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `authz.assignment_capabilities(uuid)`                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.field_accounts_started_at(uuid, uuid, text)`                                | INVOKER  | `postgres` (owner)                      |
| `private.field_account_opening(uuid, uuid, text)`                                    | INVOKER  | `postgres` (owner)                      |
| `private.field_account_opening_positions(uuid, uuid, text)`                          | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_field_account_start(uuid, uuid)`                           | INVOKER  | `postgres` (owner)                      |
| `private.field_account_practice_openings(uuid, uuid)`                                | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_field_accounts_doorway(uuid, uuid)`                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.field_account_start_receipt(uuid, uuid, text, uuid, uuid, uuid)`            | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.record_field_account_start(uuid, uuid, text, uuid, text, uuid, uuid, uuid)` | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.start_field_accounts(uuid, uuid, text, uuid, text, uuid, uuid)`        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_field_account_start(uuid, uuid, text, uuid)`                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.start_field_accounts(uuid, uuid, text, uuid, text, uuid, uuid)`              | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_field_account_start(uuid, uuid, text, uuid)`                            | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357366982_al1221_start_field_accounts.sql` gives Finance the separate `field_accounts.start` capability. Both commands lock the live assignment and its Legal Entity grants. In a disposable database, Finance can rehearse a first start with a synthetic review and no earlier position. The guard can ask for the caller’s receipt and for the one atomic start. It cannot write starts, ingestion positions or gift work directly. Only Finance sees the currencies and dates of committed rehearsals in the selected Legal Entity. The existing three readers use the immutable start to select one sealed opening. The inverse refuses once a start exists.

`start_field_accounts` checks the reviewed `manifest_sha256` (AL-1218) and `readiness_sha256` (AL-1220) before recording the rehearsal start and returns no new digest. Only a holder of `field_accounts.start` can call it, and neither digest covers a worker-to-gift pairing.
