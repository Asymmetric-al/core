## AL-2671 N4 unsent links (review of pull request 2993)

| Function                                                  | Security | EXECUTE grantees (exact)               |
| --------------------------------------------------------- | -------- | -------------------------------------- |
| `public.end_unsent_protected_link(text,bytea)`            | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.end_unsent_protected_link(uuid,text,bytea)` | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20261217010100_n4_unsent_link_end.sql` adds the guard's worker entry point that ends a protected link whose mail certainly did not go: it enters the link's organization, and ends the link only while it waits to be pressed and only for the caller that holds its verifier, as an issuance ends the link it replaces. Its `public` wrapper takes no organization and reads it from the link's own row by its selector. No grant to `tenant_guard` changes.
