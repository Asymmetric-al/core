## AL-1222 Opening corrections

| Function                                                                                         | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `authz.assignment_capabilities(uuid)`                                                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.append_field_account_correction(uuid, uuid, text, uuid, uuid, uuid, uuid, text)`        | INVOKER  | `postgres` (owner)                      |
| `private.correct_field_account_opening(uuid, uuid, text, uuid, uuid, uuid, uuid, text)`          | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.field_account_corrected_gift(uuid, uuid, text, uuid, text, uuid, uuid)`                 | INVOKER  | `postgres` (owner)                      |
| `private.field_account_opening_faults(uuid, uuid, text, boolean)`                                | INVOKER  | `postgres` (owner)                      |
| `private.field_account_correction_authority(uuid, uuid, uuid, uuid)`                             | INVOKER  | `postgres` (owner)                      |
| `private.field_account_correction_digest(uuid, text, uuid, jsonb, text)`                         | INVOKER  | `postgres` (owner)                      |
| `private.field_account_correction_proof(uuid, uuid, uuid, text)`                                 | INVOKER  | `postgres` (owner)                      |
| `private.field_account_correction_root(uuid, uuid, text)`                                        | INVOKER  | `postgres` (owner)                      |
| `private.field_account_excluded_designation(uuid, uuid, uuid, uuid)`                             | INVOKER  | `postgres` (owner)                      |
| `private.field_account_gift_targets(uuid, uuid)`                                                 | INVOKER  | `postgres` (owner)                      |
| `private.field_account_line_changes(uuid, uuid)`                                                 | INVOKER  | `postgres` (owner)                      |
| `private.field_records_of_opening_correction(uuid, uuid)`                                        | INVOKER  | `postgres` (owner)                      |
| `private.process_field_account_gift(uuid, uuid, boolean, uuid)`                                  | INVOKER  | `postgres` (owner)                      |
| `private.staff_field_account_corrections(uuid, uuid, text, uuid, uuid, uuid)`                    | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.try_adverse_field_account_correction(uuid, uuid, text, uuid, timestamp with time zone)` | INVOKER  | `postgres` (owner)                      |
| `public.correct_field_account_opening(uuid, uuid, text, uuid, text, uuid, uuid)`                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_field_account_opening_corrections(uuid, uuid, text, uuid)`                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.correct_field_account_opening(uuid, uuid, text, uuid, text, uuid, uuid)`           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_field_account_opening_corrections(uuid, uuid, text, uuid)`                    | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366983_al1222_opening_corrections.sql` grants Finance
`field_accounts.correct_opening`. The guard verifies the human assignment,
legal entity grants and current session. Its two private calls require a
synthetic start in a disposable database. The existing Giving worker can
append a fully proved adverse change to an established position through the
same writer. It cannot approve an earlier gift. Only the occurrence writer
creates entries. The inverse refuses once a successor exists.

The digests touched by `read_field_account_opening_corrections` and
`correct_field_account_opening` are `reviewedSha256` (covering the gift ID,
manifest head, authority and proved account changes) and `successor_sha256`
(stored internally on `private.field_account_opening_successors`, never
returned to any caller). Only a holder of `field_accounts.correct_opening`
receives `reviewedSha256`, alongside the exact same gift and account changes
in plain form in the same response. `read_own_support_accounts` reaches
`private.field_account_correction_root` through
`private.field_account_live_balance` to exclude pre-opening shares from the
waiting count, and returns no digest to the caller.
