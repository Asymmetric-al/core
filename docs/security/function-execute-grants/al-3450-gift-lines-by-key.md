## AL-3450 posted gift lines, read by key

| Function                                              | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------- | -------- | ----------------------------------- |
| `public.line_based_gift_lines(uuid, uuid[])`          | DEFINER  | `postgres` (owner), `service_role`  |
| `public.staff_posted_contribution_rows(uuid, uuid[])` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357364348_al3450_gift_lines_by_key.sql` changes no signature, owner or grant. It adds `SET jit = off` to `public.staff_posted_contribution_rows`, as `public.line_based_gift_lines` already has, so the higher estimated cost of the new plan does not start JIT compilation. Both functions read each asked gift by its key, with or without an intake row, and likewise its staged gift, its intake row and their lines. From an average of about 1.5 posted gifts per organization, the cost of a page no longer grows with the number of gifts of the organization. For gifts waiting for review that holds above an average of about 1.5 waiting gifts per organization (measured from 2), because `public.staged_gifts` has a unique index on `donation_id` and none on `(tenant_id, donation_id)`. They return the same rows to the same callers as before.

The rollback file restores the bodies and settings of `20270357364342_al2671_r66_imported_gift_corrections.sql`.
