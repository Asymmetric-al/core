## AL-1153 recorded support and AL-1161 publication choice

| Function                                                                            | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.read_field_account_publication(uuid)`                                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.save_field_account_publication(uuid, uuid, bigint, text, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_field_account_publication(uuid)`                                       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.save_field_account_publication(uuid, uuid, bigint, text, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.read_own_support_accounts(uuid)`                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.published_support_account(uuid, uuid, timestamp with time zone)`           | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `authz.assignment_capabilities(uuid)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357366789_al1153_support_publication.sql` adds two human commands for assignments with `field_accounts.manage_publication`. Finance sees only explicitly granted legal entities. Saving requires fresh staff proof and the version reviewed. Each change appends an immutable choice and a correlated audit record. A replay checks current authority before returning the earlier result.

The existing own-support command locks the caller's membership and live grants. Its helper checks the caller and the exact granted account again before consulting publication and start. When two accounts that the caller may see have the same legal entity and currency, the command answers `multiple` and names none of them, because the page can’t tell them apart yet. The activity-only branch never calls the balance owner. The guard gets no direct permission on ledger entries or gift evidence. No function starts an account, grants access, or moves money. The migration checks the definition hash, owner and grants of `authz.assignment_capabilities(uuid)` before replacing it whole to add `field_accounts.manage_publication` to `staff_finance`.
