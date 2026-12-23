## AL-1052 confirmed accounting policy

| Function                                                                                                            | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.accounting_policy_choices()`                                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_policy_content(text, integer, jsonb)`                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_policy_in_force(uuid, uuid, text)`                                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_policy_admission(uuid, uuid, text, integer, text)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_accounting_policy(uuid, uuid, text, integer, jsonb)`                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_accounting_policy(uuid, uuid, text, integer, jsonb, bigint, text, boolean, text, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_accounting_policy(uuid, uuid, text, integer, jsonb)`                                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.confirm_accounting_policy(uuid, uuid, text, integer, jsonb, bigint, text, boolean, text, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `authz.assignment_capabilities(uuid)`                                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270268200000_al1052_accounting_policy.sql` adds two guarded human commands with their `public` wrappers. `read_accounting_policy` needs `accounting.view` and writes nothing. `confirm_accounting_policy` needs `accounting.confirm_policy` and a fresh sign-in proof; it appends one row to `private.accounting_policy_versions` and one audit row, or nothing. The database writes the rules itself from a closed list of choices, so a caller can send neither an account role, an event nor a date basis.

A version is never changed or removed: triggers that stay on in replica mode refuse it for every role. No request role reads the table, the service role included.

`private.accounting_policy_admission` is for the command that admits a gift to the books (#1053). It holds a shared lock until that command ends, so a confirmation cannot change the rules underneath it.

The migration also replaces `authz.assignment_capabilities(uuid)` whole, with `accounting.confirm_policy` added to `staff_finance` and `tenant_administration`; its marks, owner and grants are unchanged.
