## AL-1055 the Fund of the books for each Designation

| Function                                                                                     | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.accounting_mapping_books(uuid, uuid)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_mapping_complete()`                                                      | DEFINER  | `postgres` (owner)                      |
| `private.accounting_mapping_content(text, text, integer, bigint, text, jsonb)`               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_mapping_coverage(uuid, uuid, text, text, bigint, uuid[])`                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_mapping_in_force(uuid, uuid, text, text)`                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_mapping_resolution(uuid, uuid, text, text, bigint, uuid[])`              | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_mapping_waiting(uuid, uuid, date, uuid[])`                               | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_accounting_fund_mapping(uuid, uuid)`                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.activate_accounting_fund_mapping(uuid, uuid, bigint, jsonb, text, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_accounting_fund_mapping(uuid, uuid)`                                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.activate_accounting_fund_mapping(uuid, uuid, bigint, jsonb, text, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357311000_al1055_designation_mapping.sql` adds two guarded human commands with their `public` wrappers. `read_accounting_fund_mapping` needs `accounting.view` and writes nothing. `activate_accounting_fund_mapping` needs `accounting.manage_setup` and appends one version, its assignments and one audit row, or nothing. The audit row holds ids, counts and digests, never a name.

`private.accounting_mapping_versions` and `private.accounting_mapping_assignments` are never changed or removed: triggers that stay on in replica mode refuse it for every role. `private.accounting_mapping_complete()` is a trigger function that refuses a version whose assignments are not the ones its content names. No request role reads either table, the service role included.

`private.accounting_mapping_resolution` and `private.accounting_mapping_waiting` are definers because the guard does not read which missionary or fund a gift line names. Both refuse an organization other than the one entered. The first returns ids, a reason and each line's amount and currency, the second counts and sums; neither returns a name. `read_accounting_fund_mapping` shows a restricted or high-risk missionary by the public name alone.
