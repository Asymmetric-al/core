## AL-1141 what a used command ID tells the person who sends it

| Function                                                                                            | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.field_command_reused(uuid, uuid)`                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.field_person_request_digests(jsonb)`                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.create_field_support_assignment(uuid, uuid, text, text, bigint, boolean, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.save_field_support_person(uuid, jsonb, uuid, uuid)`                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_field_support_source(uuid, uuid, uuid, jsonb, uuid, uuid)`                        | DEFINER  | `tenant_guard` (owner), `authenticated` |

A command ID counts once for a whole organization, so a command can meet an ID that a colleague used in a Legal Entity the caller can't reach. Migration `20270357366787_al1141_command_id_scope.sql` gives that caller the answer of something that doesn't exist, and writes nothing. `private.field_command_reused` decides it from the caller's assignment as it is at that moment and the Legal Entity of the first use. It reads under the guard's own row security and writes nothing. A caller who reaches that Legal Entity still reads that the ID was used, and the person who sent a command still gets its result again.

The migration changes only those answers in the text of the three commands. Their owners, grants, rights, locks and writes stay as they were.

Migration `20270357366788_al1142_same_time_same_request.sql` lets `save_field_support_person` know a request again when its time comes in another spelling. `private.field_person_request_digests` gives the hashes that a receipt of one request can hold. It reads no table and writes nothing. A receipt still keeps a hash and never the request itself.
