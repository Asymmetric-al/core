## AL-1136 support assignments and their Field Accounts

| Function                                                                                            | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.read_field_support_assignments(uuid, uuid)`                                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.create_field_support_assignment(uuid, uuid, text, text, bigint, boolean, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_field_support_assignments(uuid, uuid)`                                                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.create_field_support_assignment(uuid, uuid, text, text, bigint, boolean, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `authz.assignment_capabilities(uuid)`                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357160000_al1136_support_assignments.sql` adds two guarded human commands with their `public` wrappers. `read_field_support_assignments` needs `field_accounts.view_assignments` and writes nothing. `create_field_support_assignment` needs `field_accounts.manage_assignments`. In one transaction it appends a support assignment, its one Field Account, on the first use the confirmed currency of the Legal Entity, and one audit row for each effect, or nothing at all.

Both answer only for the Legal Entities the caller's assignment holds. An entity of another organization, one that does not exist and one the assignment does not hold get the same answer. The audit rows carry IDs and the currency, never the name of the assignment: it can be a worker's, and every staff member can read the audit log.

No request role reads or writes the three tables in `private`, the service role included, and triggers that stay on in replica mode refuse every change of a row for every role.

The migration also replaces `authz.assignment_capabilities(uuid)` whole, with the two rights added to `staff_finance` and `tenant_administration`; its marks, owner and grants are unchanged.
