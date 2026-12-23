## AL-3339 ISM-22 Eve GitHub operator approval consumption

| Function                                                                                            | Security | EXECUTE grantees (exact)           |
| --------------------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `public.consult_eve_approval_budget_policy(text,text,uuid,uuid,uuid,text,uuid,text,uuid,text,text)` | DEFINER  | `postgres` (owner), `service_role` |

`20270311150000_al3339_eve_github_approval.sql` keeps the signature, owner,
empty search path and grants. For the GitHub operator, the wrapper returns
the approval ID when the same allowed decision recorded that approval for
the actor, tenant, action and target. The existing policy function still
checks expiry, consumes the approval, charges the budget and records the audit.
