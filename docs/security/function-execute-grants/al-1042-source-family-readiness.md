## AL-1042 source families stay dark until they are ready

| Function                                                                                                                                                    | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.accounting_source_contracts()`                                                                                                                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_environment_marker()`                                                                                                                   | INVOKER  | `postgres` (owner)                      |
| `private.accounting_environment()`                                                                                                                          | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_source_readiness(uuid, uuid)`                                                                                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_source_admission(uuid, uuid, text, integer, text)`                                                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.record_accounting_source_readiness(uuid, uuid, text, bigint, boolean, text, integer, boolean, text[], text, timestamptz, timestamptz, text, text)` | INVOKER  | `postgres` (owner)                      |
| `tenant_guard.read_accounting_doorway(uuid, uuid)`                                                                                                          | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270268140000_al1042_source_family_readiness.sql` adds the closed list of source families, the one readiness decision, the check that a command must pass before it admits source work, and the writer. No request role can call the writer, the service role included: the ticket that ships a producer grants it to that producer's own command. A producer command owned by `tenant_guard` also needs INSERT on `private.accounting_source_readiness_changes` and an insert policy keyed on the guard's tenant, from that same migration. A declaration may name only record types in the closed list, so a new type ships with the migration that extends the list.

A readiness record counts only in the environment it was made in. `private.accounting_environment()` is a definer because `postgres` alone may read the environment marker; it takes no argument, returns the marker's kind and leaves the guard without any privilege in `platform`. It calls `private.accounting_environment_marker()`, an invoker only its owner may execute, because the catalog gate lets no definer outside the command schemas name one (`WRAPPER_DEFINER`). `private.is_disposable_environment()` serves the media purge definers in the same way.

The migration also replaces `tenant_guard.read_accounting_doorway(uuid, uuid)` whole, so that a found answer lists each family with its status. Its marks, owner and grants are unchanged.
