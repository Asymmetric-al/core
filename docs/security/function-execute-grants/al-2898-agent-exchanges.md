## AL-2898 step 6 C1, agent credential exchanges

| Function                                                                                                            | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.agent_client_host(text)`                                                                                   | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.agent_connection_state(authz.agent_connections)`                                                           | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.issue_agent_token(authz.agent_connections, bytea, bytea, integer, timestamp with time zone)`               | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.close_agent_connection(uuid, uuid, text, uuid)`                                                            | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.end_live_agent_connection(authz.agent_connections, text, uuid)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.agent_exchange_refusal(authz.agent_connections, uuid, text)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.refuse_agent_exchange(authz.agent_connections, uuid, text, text, text, integer, timestamp with time zone)` | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.exchange_agent_code(uuid, bytea, text, text, text, text, bytea, bytea)`                               | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.exchange_agent_refresh(uuid, bytea, text, text, bytea, bytea)`                                        | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.end_agent_connection_by_token(uuid, bytea, text)`                                                     | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.exchange_agent_code(bytea, text, text, text, text, bytea, bytea)`                                           | INVOKER  | `postgres` (owner), `service_role`     |
| `public.exchange_agent_refresh(bytea, text, text, bytea, bytea)`                                                    | INVOKER  | `postgres` (owner), `service_role`     |
| `public.end_agent_connection_by_token(bytea, text)`                                                                 | INVOKER  | `postgres` (owner), `service_role`     |
| `public.trim_agent_credentials(integer)`                                                                            | DEFINER  | `postgres` (owner), `service_role`     |
| `authz.refuse_agent_connection_reopening()`                                                                         | INVOKER  | `postgres` (owner)                     |

Migration `20270357366450_al2898_agent_exchanges.sql` makes the three wrappers derive the organization from the presented digest. The guard checks it again under row security. Only the bounded cleanup crosses organizations. The trigger runs on updates and no request role can call it. The idle check replaces `agent_connection_state` with the same grants. The rollback restores the previous check and removes the new functions only while the tables are empty.
