## AL-1042 source families stay dark until they are ready

| Function                                                                                                                                                    | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.accounting_source_contracts()`                                                                                                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `platform.environment_kind()`                                                                                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_environment()`                                                                                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_source_readiness(uuid, uuid)`                                                                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_source_admission(uuid, uuid, text, integer, text)`                                                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.record_accounting_source_readiness(uuid, uuid, text, bigint, boolean, text, integer, boolean, text[], text, timestamptz, timestamptz, text, text)` | INVOKER  | `postgres` (owner)                      |
| `tenant_guard.read_accounting_doorway(uuid, uuid)`                                                                                                          | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270268140000_al1042_source_family_readiness.sql` adds the closed list of source families, the one readiness decision, the check that a command must pass before it admits source work, and the writer. No request role can call the writer, the service role included: the ticket that ships a producer grants it to that producer's own command. `platform.environment_kind()` is unchanged but for the new grantee: a readiness record counts only in the environment it was made in, so the guard reads the marker's kind, with USAGE on `platform`, SELECT on that one column and a read policy. It gets no platform command.

The migration also replaces `tenant_guard.read_accounting_doorway(uuid, uuid)` whole, so that a found answer lists each family with its status. Its marks, owner and grants are unchanged.
