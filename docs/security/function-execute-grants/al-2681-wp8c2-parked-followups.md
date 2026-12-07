## Functions for AL-2681 WP8c2 parked follow-ups

| Function                                                                               | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.parked_item_evidence(uuid,text,uuid)`                                         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.parked_decision_operation(uuid,text,boolean,uuid,jsonb)`                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.parked_allocation_destinations(uuid,text,uuid,integer,uuid,text,uuid[])` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.parked_allocation_destinations(text,uuid,integer,uuid,text,uuid[])`            | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270124010000_wp8c2_parked_followups.sql` adds the four functions above. The parked-work reader checks signed payment identity before choosing its newest evidence. The resolver independently verifies the submitted event under lock. Existing staff entry points keep their owners, marks and grants.

The destination lookup intersects a bounded staff-directory page with the eligible targets of the signed collection. Its payment binding determines the legal entity. Existing directory permissions govern display names.
