## AL-2310 service accounts for agents

| Function                                           | Security | EXECUTE grantees (exact) |
| -------------------------------------------------- | -------- | ------------------------ |
| `authz.set_service_account_updated_at()` (trigger) | INVOKER  | `postgres` (owner)       |

Migration `20270357361000_al2310_service_accounts.sql` adds the function for the trigger `service_accounts_set_updated_at`, which moves `updated_at` when a row of `authz.service_accounts` changes. A trigger needs no EXECUTE to fire, so nobody else has it. The migration adds no other function, and no role gets a privilege on its two tables.
