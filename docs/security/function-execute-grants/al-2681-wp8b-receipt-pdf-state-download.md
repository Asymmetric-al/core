## AL-2681 WP8b receipt PDF state and caller-session download

| Function                                              | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------- | -------- | ----------------------------------- |
| `public.donor_own_receipt_file_download(uuid)`        | DEFINER  | `postgres` (owner), `authenticated` |
| `public.donor_own_receipt_file_projections(uuid[])`   | DEFINER  | `postgres` (owner), `authenticated` |
| `public.donor_own_receipt_file_states(uuid[])`        | DEFINER  | `postgres` (owner), `authenticated` |
| `public.staff_receipt_file_projection(uuid)`          | DEFINER  | `postgres` (owner), `authenticated` |
| `private.current_receipt_file_projection(uuid, uuid)` | INVOKER  | `postgres` (owner)                  |
| `private.receipt_file_projection_proof(uuid, jsonb)`  | INVOKER  | `postgres` (owner)                  |

Migration `20270216010000_al2681_receipt_pdf_state_download.sql` adds the two private projection helpers and three scoped `authenticated` `SECURITY DEFINER` readers, and replaces `public.donor_own_receipt_file_states(uuid[])` whole while preserving its signature, owner (`postgres`), empty `search_path`, volatility (`STABLE`), parallel safety (`PARALLEL UNSAFE`) and grants. `PUBLIC`, `anon`, `service_role` and `tenant_guard` hold no `EXECUTE` on any of the six functions; `authenticated` holds `EXECUTE` only on the four `public.*` functions. The three donor functions resolve organization and donor identity from `private.require_caller_donor_scope()`; `public.staff_receipt_file_projection(uuid)` resolves organization from `authz.current_tenant_id()`, requires `authz.staff_read()` and `authz.assignment_holds('admin.gifts.manage')`, and checks the tenant policy's `pdf_capability` via `authz.assignment_holds` only after finding a due gift in that organization. The inline Down block drops the five new functions and restores `public.donor_own_receipt_file_states(uuid[])` to its previous definition and grants.
