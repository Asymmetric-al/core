## AL-2898 step 6 C2, a person allows, refuses and ends a program that acts as an agent

| Function                                                                                | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.lock_own_agent_request(tenant_guard.command_context, uuid)`                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.agent_request_is_open(authz.agent_authorization_requests)`                     | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.agent_code_is_open(authz.agent_authorization_requests)`                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.usable_agent_rights(uuid, uuid, uuid, text[])`                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.first_agent_connection_end(authz.agent_connections)`                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.end_connections_of_lost_address()` (trigger)                                   | DEFINER  | `postgres` (owner)                      |
| `tenant_guard.start_agent_connection(uuid, uuid, text, text, text, text, text[], text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.check_agent_client(uuid, uuid, text)`                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.allow_agent_connection(uuid, uuid, uuid, uuid, text[], bytea)`            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.refuse_agent_connection(uuid, uuid)`                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.end_agent_connection(uuid, uuid)`                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.end_program_connections(uuid, text)`                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.stop_all_agents(uuid, text)`                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.list_agent_connections(uuid, uuid)`                                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.start_agent_connection(uuid, uuid, text, text, text, text, text[], text)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.check_agent_client(uuid, uuid, text)`                                           | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.allow_agent_connection(uuid, uuid, uuid, uuid, text[], bytea)`                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.refuse_agent_connection(uuid, uuid)`                                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.end_agent_connection(uuid, uuid)`                                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.end_program_connections(uuid, text)`                                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.stop_all_agents(uuid, text)`                                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.list_agent_connections(uuid, uuid)`                                             | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357366659_al2898_agent_consent_commands.sql` adds the eight commands with which an administrator allows, refuses and ends a program, the five helpers they share, and the function of the three triggers that end an organization's connections when its web address for agents is lost. Each command opens with `tenant_guard.begin_human_command` under `people.manage_members`. The migration changes no function that exists and gives no role a privilege on a table. A trigger needs no EXECUTE to fire, so nobody but its owner has it on the trigger function. The rollback removes all of it and keeps every row.
