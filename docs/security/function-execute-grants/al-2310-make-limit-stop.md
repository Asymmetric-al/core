## AL-2310 make, limit and stop agents

| Function                                                                      | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `authz.agent_capabilities()`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `authz.refuse_service_account_restart()` (trigger)                            | INVOKER  | `postgres` (owner)                      |
| `authz.set_service_account_updated_at()` (trigger)                            | INVOKER  | `postgres` (owner)                      |
| `private.hold_agent_work(uuid)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.share_agent_work(uuid)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.stop_agents_of_ended_owner()` (trigger)                              | DEFINER  | `postgres` (owner)                      |
| `public.list_agents(uuid, boolean, timestamptz, uuid)`                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.make_agent(uuid, uuid, text, text[], timestamptz)`                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_agent_rights(uuid, uuid, text[], timestamptz, timestamptz)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.stop_agent(uuid, uuid, text)`                                         | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.agent_rights(uuid, uuid)`                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.lendable_agent_rights(uuid, text[], timestamptz)`               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.list_agents(uuid, boolean, timestamptz, uuid)`                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.lock_live_agent(uuid, uuid, uuid, bigint, text)`                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.make_agent(uuid, uuid, text, text[], timestamptz)`              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_agent_rights(uuid, uuid, text[], timestamptz, timestamptz)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.stop_agent(uuid, uuid, text)`                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357364900_al2310_make_limit_stop_agents.sql` adds the list of rights an agent may be given, the four commands an administrator uses with their wrappers, the two helpers those commands share, the two that take the `agent_work` queue, and the triggers that keep a stopped agent stopped and end an agent with its owner. It replaces two functions with the same signature, owner and grants: `tenant_guard.lock_live_agent` joins that queue first and also asks whether the right is still on the list, and `authz.set_service_account_updated_at` moves `updated_at` with every change, also within one transaction, because `set_agent_rights` compares it. It drops no function. A trigger needs no EXECUTE to fire, so nobody but its owner has it on the three trigger functions.
