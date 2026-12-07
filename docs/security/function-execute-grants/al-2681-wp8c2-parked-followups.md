## Functions for AL-2681 WP8c2 parked follow-ups

| Function                                                          | Security | EXECUTE grantees                   |
| ----------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.parked_item_evidence(uuid,text,uuid)`                    | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.parked_decision_operation(uuid,text,boolean,uuid,jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard` |

The parked-work reader checks signed payment identity before choosing its newest evidence. The resolver independently verifies the submitted event under lock. Existing staff entry points keep their owners, marks and grants.
