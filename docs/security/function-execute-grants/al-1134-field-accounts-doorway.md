## AL-1134 the Field Accounts doorway

| Function                                               | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------ | -------- | --------------------------------------- |
| `tenant_guard.read_field_accounts_doorway(uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_field_accounts_doorway(uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `authz.assignment_capabilities(uuid)`                  | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270276160000_al1134_field_accounts_doorway.sql` adds one guarded human read with its `public` wrapper. It needs `field_accounts.view` and writes nothing. It answers that Field Accounts has not started, the Legal Entity's name and the time, and reads no gift, fund, person or amount. An entity of another organization, one that does not exist and one the caller's assignment does not hold get the same answer.

The migration also replaces `authz.assignment_capabilities(uuid)` whole, with `field_accounts.view` added to `staff_finance` and `tenant_administration`; its marks, owner and grants are unchanged.
