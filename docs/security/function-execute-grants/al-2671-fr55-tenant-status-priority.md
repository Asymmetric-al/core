## AL-2671 FR55 a suspension is not passed by later commands

| Function                                                 | Security | EXECUTE grantees (exact)            |
| -------------------------------------------------------- | -------- | ----------------------------------- |
| `private.share_lock_tenant(uuid)`                        | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.lock_tenant(uuid)`                              | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `platform.set_tenant_status(uuid, text, text)`           | DEFINER  | `postgres` (owner), `authenticated` |
| `public.update_donor_portal_profile(uuid, jsonb, jsonb)` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.update_own_profile(uuid, jsonb, jsonb)`          | DEFINER  | `postgres` (owner), `authenticated` |
| `public.set_donor_avatar(uuid, uuid)`                    | DEFINER  | `postgres` (owner), `authenticated` |
| `private.set_tenant_deductibility_default(uuid, text)`   | DEFINER  | `postgres` (owner), `tenant_guard`  |

Migration `20270319010000_al2671_tenant_status_priority.sql` replaces these seven
functions in place. Signatures, owners, marks and grants are unchanged, and no
function gains a privilege on `public.tenants`. The two `private` helpers join
the `tenant_status` queue, a transaction advisory lock keyed on the
organization, before they lock its row; `platform.set_tenant_status` takes that
queue alone when it suspends or reactivates. The three `public` commands now
read the status through `private.share_lock_tenant` instead of locking the row
themselves, and the default deductibility answer takes `private.lock_tenant`
before it changes the row. The rule is in [`tenant-guard.md`](../tenant-guard.md), "Locking the
organization". The rollback restores the seven definitions exactly.
