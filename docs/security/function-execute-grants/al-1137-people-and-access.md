## AL-1137 people and access on a support assignment

| Function                                                          | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.read_field_support_people(uuid, uuid, uuid)`        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.save_field_support_person(uuid, jsonb, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_own_support_accounts(uuid)`                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_field_support_people(uuid, uuid, uuid)`              | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.save_field_support_person(uuid, jsonb, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_own_support_accounts(uuid)`                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `authz.assignment_support_assignments(uuid)`                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `authz.assignment_capabilities(uuid)`                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.field_support_effective_end(uuid)`                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.check_field_support_intervals()`                         | INVOKER  | `postgres` (owner)                      |
| `private.withdraw_support_access_with_membership()`               | DEFINER  | `postgres` (owner)                      |

Migration `20270357366635_al1137_people_and_access.sql` adds three guarded human commands with their `public` wrappers. `read_field_support_people` needs `field_accounts.view_assignments` and writes nothing. `save_field_support_person` needs `field_accounts.manage_people`: in one transaction it records that a person takes part or no longer does, gives or withdraws a missionary's access, or both, with one audit row for each effect. Giving and withdrawing access also need a fresh staff sign-in proof. `read_own_support_accounts` needs `field_accounts.view_own` and answers only for the live grants of the caller's own live membership.

Staff act only on the support assignments of the Legal Entities their assignment holds. A support assignment, worker, association or membership of another organization, one that does not exist and one out of reach get the same answer. The audit rows carry IDs and times, never a name.

Each new grant has its own version. A withdrawal must match the live version that staff reviewed, even if access was withdrawn and granted again to the same membership. An exact retry returns the original result. A stale review asks staff to start again and leaves the replacement grant intact.

When staff request only access and the system refuses it, the command records a failed receipt without a grant or an audit row. After the usual caller checks, an identical retry returns `blocked` with the original reason even if the person can now sign in. Staff must use a new command ID to try again. If the association succeeded while access was blocked, the receipt records that success and a retry returns `exact_replay`.

The missionary read checks live grants before deciding what to show. It returns the account details for a single account, a notice without account data for several, and the ordinary missing result for none. The assignment labels that staff use stay private. The accessible selector and names approved for missionaries belong to #1138.

No request role reads or writes the three tables, the service role included. Triggers that stay on in replica mode refuse every change of an association or its end for every role, and refuse two overlapping associations of one person with one support assignment, whoever writes them.

An end that lies ahead can be moved to an earlier time by recording a further one; both rows stay. `private.field_support_effective_end(uuid)` answers which end counts, the earliest, and every reader and check asks it. It reads one table under the caller's own row security and writes nothing.

The two trigger functions run only from their triggers. `private.withdraw_support_access_with_membership()` withdraws the grants of a membership that ends, with an audit row for each, so that a membership made live again opens nothing by itself.

The migration also replaces `authz.assignment_capabilities(uuid)` whole, with `field_accounts.manage_people` added to `staff_finance` and the new bundle `missionary_support` (`field_accounts.view_own`) for `member:missionary`; its marks, owner and grants are unchanged.
