## AL-2983 Finance approvals

| Function                              | Security | EXECUTE grantees (exact)           |
| ------------------------------------- | -------- | ---------------------------------- |
| `authz.assignment_capabilities(uuid)` | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270357366719_al2983_finance_approvals.sql` replaces the function
in place. The starter Finance role gains refund and posted-gift correction
approval. The signature, owner, marks, search path and grants stay the same.
