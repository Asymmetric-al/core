## AL-2898 two reads for agents, and how often they may ask

| Function                                                                   | Security | EXECUTE grantees (exact)               |
| -------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `public.agent_read_accounting_report(bytea, text, date, date)`             | INVOKER  | `postgres` (owner), `service_role`     |
| `public.agent_read_accounting_report_gaps(bytea, text, date)`              | INVOKER  | `postgres` (owner), `service_role`     |
| `public.take_agent_request(bytea, text)`                                   | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.agent_read_accounting_report(uuid, bytea, text, date, date)` | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.agent_read_accounting_report_gaps(uuid, bytea, text, date)`  | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.take_agent_request(uuid, bytea, text)`                       | DEFINER  | `service_role`, `tenant_guard` (owner) |

Migration `20270357366440_al2898_agent_reads.sql` opens the accounting report and what a report may be missing to agents outside the app. An agent is not signed in, so Core's server calls with the service key, from `packages/api/src/agents/database.ts` alone. The service key proves nothing about the agent: the two report entries in `tenant_guard` open with `tenant_guard.begin_agent_command`, which proves the access token by its digest and everything behind it. `tenant_guard.take_agent_request` counts a request before that and proves nothing: `admitted` only means that the agent is within its limit. No signed-in person and no visitor runs any of the six.

A wrapper reads the organization of a token from `authz.agent_tokens`, whose columns `id`, `access_digest` and `tenant_id` `service_role` may read since `20270357366430`. The three wrappers stand in `AGENT_TOKEN_READERS` with their limits, 5 seconds for each call and 2 seconds for one lock.

`private.agent_request_counts` belongs to `postgres`. `tenant_guard` reads, inserts and updates it; nobody else reaches it.
