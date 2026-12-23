## AL-3581 which Legal Entities a staff assignment may act in

| Function                                                                                               | Security | EXECUTE grantees (exact)                            |
| ------------------------------------------------------------------------------------------------------ | -------- | --------------------------------------------------- |
| `authz.assignment_legal_entities(uuid)`                                                                | INVOKER  | `postgres` (owner), `authenticated`, `tenant_guard` |
| `private.accounting_legal_entity(uuid, uuid)`                                                          | INVOKER  | `postgres` (owner), `tenant_guard`                  |
| `private.give_staff_their_only_legal_entity()` (trigger)                                               | DEFINER  | `postgres` (owner)                                  |
| `tenant_guard.set_assignment_legal_entity(uuid, uuid, text, uuid, boolean, text)`                      | DEFINER  | `tenant_guard` (owner), `authenticated`             |
| `tenant_guard.change_membership_role(uuid, uuid, text, text, boolean, text, timestamp with time zone)` | DEFINER  | `tenant_guard` (owner), `authenticated`             |
| `public.set_assignment_legal_entity(uuid, uuid, text, uuid, boolean, text)`                            | INVOKER  | `postgres` (owner), `authenticated`                 |
| `public.current_assignment_legal_entities()`                                                           | INVOKER  | `postgres` (owner), `authenticated`                 |

Migration `20270271050000_al3581_assignment_legal_entities.sql` adds the grants a staff assignment holds on Legal Entities. `set_assignment_legal_entity` needs `people.manage_members` and a fresh staff proof; it gives one grant, or withdraws it from the assignment and from the person's ended staff assignments, and writes one audit row, or nothing. A signed-in caller of `authz.assignment_legal_entities` reads through row security, so it answers only for the assignment the request uses.

The migration also replaces two functions whole, with their marks, owners and grants unchanged. `private.accounting_legal_entity(uuid, uuid)` looks only at the entities the caller's assignment holds. `tenant_guard.change_membership_role` takes the person's entities along when a role change moves them to another assignment.
