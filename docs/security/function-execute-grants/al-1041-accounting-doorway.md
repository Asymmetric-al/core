## AL-1041 the Accounting doorway

| Function                                                              | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.accounting_legal_entity(uuid, uuid)`                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_accounting_doorway(uuid, uuid)`                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.start_accounting_setup(uuid, uuid, bigint, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_accounting_doorway(uuid, uuid)`                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.start_accounting_setup(uuid, uuid, bigint, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `authz.assignment_capabilities(uuid)`                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270268113000_al1041_accounting_doorway.sql` adds two guarded human commands with their `public` wrappers. `read_accounting_doorway` needs `accounting.view` and writes nothing. `start_accounting_setup` needs `accounting.manage_setup`; it writes one row of `public.accounting_roots` and one audit row, or nothing. An entity of another organization and one that does not exist get the same answer.

The migration also replaces `authz.assignment_capabilities(uuid)` whole, with both accounting capabilities added to `staff_finance` and `tenant_administration`; its marks, owner and grants are unchanged.
