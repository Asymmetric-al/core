## AL-2671 FR114: a donor claims an imported record

| Function                                                        | Security | EXECUTE grantees (exact)            |
| --------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.confirm_import_addresses(uuid, text, text)`             | INVOKER  | `postgres` (owner), `authenticated` |
| `tenant_guard.confirm_import_addresses(uuid, uuid, text, text)` | DEFINER  | `authenticated`                     |
| `private.import_address_confirmed(uuid, uuid)`                  | DEFINER  | `postgres` (owner)                  |
| `private.is_shared_mailbox_name(text)`                          | INVOKER  | `postgres` (owner)                  |
| `private.donor_is_from_import(uuid, uuid, uuid)`                | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.account_claim_donor(uuid, text, uuid)`                 | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.account_claim_donor_by_id(uuid, uuid, uuid)`           | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `tenant_guard.import_batch_status(uuid, uuid, bigint)`          | INVOKER  | `postgres` (owner), `tenant_guard`  |

Migration `20270357366622_al2671_imported_donor_claim.sql` adds the first five and replaces the body of the last three, whose signatures, marks, owners and grants stay. The command opens with `tenant_guard.begin_human_command` for `imports.commit` and asks for a tenant administrator's staff assignment. `private.import_address_confirmed` and `private.is_shared_mailbox_name` are called only by the `postgres`-owned claim matchers, so no other role may execute them. `private.donor_is_from_import` answers whether one donor came from one import; the guard calls it when a confirmation is withdrawn, because it may not read `public.donors`.
