## AL-2898 the proof for an agent's request that reads nothing

| Function                                                    | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------- | -------- | -------------------------------------- |
| `public.agent_can_view_accounting(bytea, text)`             | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.agent_can_view_accounting(uuid, bytea, text)` | DEFINER  | `service_role`, `tenant_guard` (owner) |

Migration `20270357366767_al2898_agent_endpoint_proof.sql` lets the endpoint for agents (`/api/mcp`) prove a token before it answers which reads there are. That answer comes from the code and reads no business row, but ADR-0240 has every request proved. The entry opens with `tenant_guard.begin_agent_command` and the right `accounting.view`, as the two reads of `20270357366440` do, and answers `allowed` or a refusal. `allowed` holds for that answer only: each read proves the token again.

Core's server calls it from `packages/api/src/agents/database.ts` alone. The wrapper stands in `AGENT_TOKEN_READERS` with 5 seconds for a call and 2 seconds for one lock. No signed-in person and no visitor runs either function. The migration changes no function that exists and gives no role a privilege on a table.
