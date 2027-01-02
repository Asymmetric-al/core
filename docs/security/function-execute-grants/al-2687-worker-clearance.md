## AL-2687 worker clearance and sensitive reads

| Function                                                                              | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `authz.assignment_has_security_clearance(uuid)`                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.end_identity_access_with_membership()`                                       | DEFINER  | `postgres` (owner)                      |
| `private.end_identity_requests_on_lower_level()`                                      | DEFINER  | `postgres` (owner)                      |
| `private.erase_identity_access()`                                                     | DEFINER  | `postgres` (owner)                      |
| `private.guard_erased_identity_access()`                                              | DEFINER  | `postgres` (owner)                      |
| `private.is_same_person(uuid, uuid)`                                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.decide_identity_access(uuid, boolean, integer, boolean)`                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.end_identity_access(uuid)`                                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_identity_access(uuid)`                                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_security_clearance()`                                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_sensitive_reads(text, timestamp with time zone, uuid, uuid)`             | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.request_identity_access(uuid, uuid, text, integer)`                           | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.review_identity_emergency(uuid, text)`                                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_security_clearance_role(text, boolean, text)`                             | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.start_identity_emergency(uuid, uuid, text)`                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.decide_identity_access(uuid, uuid, boolean, integer, boolean)`          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.end_identity_access(uuid, uuid)`                                        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.live_identity_grant(uuid, uuid, uuid)`                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.lock_live_staff(tenant_guard.command_context)`                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_identity_access(uuid, uuid)`                                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_security_clearance(uuid)`                                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_sensitive_reads(uuid, text, timestamp with time zone, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.request_identity_access(uuid, uuid, uuid, text, integer)`               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.require_security_clearance(tenant_guard.command_context)`               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.review_identity_emergency(uuid, uuid, text)`                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_security_clearance_role(uuid, text, boolean, text)`                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.start_identity_emergency(uuid, uuid, uuid, text)`                       | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366943_al2687_worker_clearance.sql` limits identity reveals to active staff with clearance or a live grant for the selected worker. The existing reveal signature keeps its grantees. An opening writes both the audit event and the sensitive-read record in that transaction.

The signed-in caller uses the public wrappers. The guard can read and insert the three new tenant-scoped tables, update a role decision and its provenance, and update the decision, expiry, ending or review of a grant. It cannot update a sensitive read or delete any of the three records. The login and erasure triggers run inside the transaction changing the membership or worker.
