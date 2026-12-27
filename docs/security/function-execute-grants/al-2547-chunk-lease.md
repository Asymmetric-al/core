## AL-2547 chunk lease for long workflow jobs

| Function                                                                                    | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.claim_workflow_chunk(uuid, uuid, integer, bigint, integer, integer, boolean)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.renew_workflow_chunk(uuid, uuid, bigint, integer)`                            | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.complete_workflow_chunk(uuid, uuid, bigint, jsonb, boolean)`                  | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.claim_workflow_chunk(uuid, uuid, integer, bigint, integer, integer, boolean)`       | INVOKER  | `postgres` (owner), `service_role`     |
| `public.renew_workflow_chunk(uuid, uuid, bigint, integer)`                                  | INVOKER  | `postgres` (owner), `service_role`     |
| `public.complete_workflow_chunk(uuid, uuid, bigint, jsonb, boolean)`                        | INVOKER  | `postgres` (owner), `service_role`     |

Migration `20270323510000_al2547_chunk_lease.sql` adds one lease for each chunk of a long job. Each wrapper reads the organization from the stored dispatch request and passes only that value on. The caller's expected organization must match it, or the answer is `unknown_anchor`. The guard function enters the organization, locks the request and then the lease, and compares the fencing token in the statement that writes.

The trigger function `private.set_chunk_request_deadline()` is `INVOKER`, owned by `postgres`, and no other role holds `EXECUTE` on it. It sets the recovery deadline of a new `workflows/chunk.requested` row and nothing else.

The guard gets `SELECT`, `INSERT` and `UPDATE` on `public.workflow_chunk_leases` and no `DELETE`. `anon`, `authenticated` and `service_role` hold nothing on the table. The migration revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name before it grants.
