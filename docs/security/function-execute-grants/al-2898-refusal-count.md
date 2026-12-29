## AL-2898 refusal count, agent credential exchange audit limits

| Function                                                                                                                                      | Security | EXECUTE grantees (exact)               |
| --------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.issue_agent_token(authz.agent_connections, bytea, bytea, integer, timestamp with time zone, integer, timestamp with time zone)`      | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `private.refuse_agent_exchange(authz.agent_connections, uuid, text, text, text, integer, timestamp with time zone, timestamp with time zone)` | INVOKER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.exchange_agent_code(uuid, bytea, text, text, text, text, bytea, bytea)`                                                         | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.exchange_agent_refresh(uuid, bytea, text, text, bytea, bytea)`                                                                  | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.end_agent_connection_by_token(uuid, bytea, text)`                                                                               | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270357521100_al2898_refusal_count.sql` adds the seven-argument `private.issue_agent_token` overload and the eight-argument `private.refuse_agent_exchange` overload for `tenant_guard` alone, and replaces the three `tenant_guard` exchange and revocation functions in place with the same owner and `service_role` EXECUTE grants so refused tries are counted apart from allowed tries for the 21-refusal audit cap. Earlier helper overloads stay in place for expand-only compatibility; `rollback_20270357521100_al2898_refusal_count.sql` restores the three `tenant_guard` functions and drops the two new overloads.
