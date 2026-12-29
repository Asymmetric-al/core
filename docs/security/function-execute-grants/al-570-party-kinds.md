## AL-570 party kinds and relationships

| Function                                                        | Security | EXECUTE grantees (exact) |
| --------------------------------------------------------------- | -------- | ------------------------ |
| `private.guard_party_kind()`                                    | INVOKER  | `postgres` (owner)       |
| `private.household_members_no_overlap()`                        | INVOKER  | `postgres` (owner)       |
| `private.record_party_kind(uuid, uuid, text, text, text, text)` | INVOKER  | `postgres` (owner)       |
| `private.record_worker_party_kind()`                            | DEFINER  | `postgres` (owner)       |
| `private.record_donor_party_kind()`                             | DEFINER  | `postgres` (owner)       |
| `private.import_states_individual(private.import_bindings)`     | INVOKER  | `postgres` (owner)       |
| `private.record_import_party_kind()`                            | DEFINER  | `postgres` (owner)       |
| `private.fill_party_kinds(uuid, integer)`                       | INVOKER  | `postgres` (owner)       |

`20270357366617_al570_party_kind.sql` guards the kind and its source.
`20270357366619_al570_households_and_organizations.sql` adds the overlap check,
the three writer triggers, their shared function and the offline fill. The
binding trigger and the fill both check the original import row for an
explicit individual type. The triggers can document a fact without giving the
caller direct access to the party columns or organization profiles. No
callable command is added.
