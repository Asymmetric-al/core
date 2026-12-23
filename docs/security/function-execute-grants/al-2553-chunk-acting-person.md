## AL-2553 acting person and pause of a workflow chunk

| Function                                                                   | Security | EXECUTE grantees (exact)               |
| -------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.complete_workflow_chunk(uuid, uuid, bigint, jsonb, boolean)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.pause_workflow_chunk(uuid, uuid, bigint, integer)`           | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.pause_workflow_chunk(uuid, uuid, bigint, integer)`                 | INVOKER  | `postgres` (owner), `service_role`     |

Migration `20270350120000_al2553_chunk_acting_person.sql` replaces the completion with its signature, owner and grants unchanged, and adds the pause. The wrapper reads the organization from the stored dispatch request and passes only that value on. The caller's expected organization must match it, or the answer is `unknown_anchor`. The migration revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name before it grants.
