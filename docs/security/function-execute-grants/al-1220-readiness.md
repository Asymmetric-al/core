## AL-1220 Readiness for the first start

| Function                                                                                         | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.field_records_of_readiness_review(uuid, uuid)`                                          | INVOKER  | `postgres` (owner)                      |
| `private.field_account_release_generation()`                                                     | INVOKER  | `postgres` (owner)                      |
| `private.field_account_readiness_inputs(uuid, uuid, text, uuid, uuid)`                           | INVOKER  | `postgres` (owner)                      |
| `private.field_account_readiness_review(uuid, uuid, text, uuid, uuid)`                           | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.field_account_review_objections(uuid, uuid, text, uuid, text, uuid, uuid, boolean)`     | INVOKER  | `postgres` (owner)                      |
| `private.field_account_readiness_faults(uuid, uuid, text, uuid, text, uuid, uuid)`               | INVOKER  | `postgres` (owner)                      |
| `private.field_account_rehearsal_faults(uuid, uuid, text, uuid, text, uuid, uuid)`               | INVOKER  | `postgres` (owner)                      |
| `tenant_guard.read_field_account_readiness(uuid, uuid, text)`                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.prepare_field_account_readiness(uuid, uuid, text, uuid, uuid, bigint, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_field_account_readiness(uuid, uuid, text)`                                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.prepare_field_account_readiness(uuid, uuid, text, uuid, uuid, bigint, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357366981_al1220_field_account_readiness.sql` lets Finance prepare a review of one complete opening from zero. Both commands require a live assignment with `field_accounts.prepare_opening` and a grant for that Legal Entity. The reader checks the entered organization and asks the owning functions for their evidence. The guard can insert the review and audit entry. Neither command starts Field Accounts.

Only D17 may use the final reproof inside its own transaction and with its own permission. The production check refuses absent deployment and production shadow evidence. The rehearsal check requires both a synthetic comparison and a database marked disposable. Neither check writes anything.

The digests touched by `read_field_account_readiness` and `prepare_field_account_readiness` (`readiness_sha256`, `schemaSha256`, `codeSha256`, `releaseSha256`, `planSha256`, `consequencesSha256`, `manifestSha256` and `resultSha256`) cover schema and code definitions, the adoption plan, readiness objections, and the AL-1218/AL-1219 digests. They cover no individual gift or worker-to-gift pairing, and only a holder of `field_accounts.prepare_opening` receives them alongside the same readiness facts in plain form.
