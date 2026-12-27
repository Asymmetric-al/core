## AL-2898 begin an agent's command

| Function                                                    | Security | EXECUTE grantees (exact)           |
| ----------------------------------------------------------- | -------- | ---------------------------------- |
| `private.agent_connection_state(authz.agent_connections)`   | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.agent_home_address(uuid)`                          | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.agent_refusal(uuid, uuid, text, text)`             | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.agent_request_host(text)`                          | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.agent_scope_ok(text[])`                            | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.take_agent_slot(uuid, uuid)`                       | INVOKER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.begin_agent_command(uuid, bytea, text, text)` | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270357366430_al2898_begin_agent_command.sql` adds `tenant_guard.begin_agent_command`, which proves an agent's access token in the transaction that does the work, and its helpers. Nobody but `tenant_guard` runs them: no signed-in person, no visitor and not the service key. An agent's entry is a guard-owned `SECURITY DEFINER` function that only `service_role` runs and that opens with it. `20270357366440` adds the first two.

The migration also makes `authz.agent_connections` and `authz.agent_tokens`. `tenant_guard` reads both and locks a connection (`UPDATE (ended_at)`). `service_role` reads `id`, `access_digest` and `tenant_id` of a token, so that a wrapper can find the organization of a request. This migration lets nobody insert. `20270357366450` adds the refresh digest and the guard's inserts.
