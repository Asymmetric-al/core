## AL-2671 R66 corrections of imported gifts

| Function                                              | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------- | -------- | ----------------------------------- |
| `public.line_based_gift_lines(uuid, uuid[])`          | DEFINER  | `postgres` (owner), `service_role`  |
| `public.staff_posted_contribution_rows(uuid, uuid[])` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.staff_crm_person_record(uuid, integer)`       | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357364342_al2671_r66_imported_gift_corrections.sql` adds no function and changes no grant. It replaces three functions in place with the same signature, owner, marks and grants. `public.staff_posted_contribution_rows` and `public.line_based_gift_lines` also answer for a posted gift without an intake row, one that an organization imported, when they are asked for its id. `public.staff_crm_person_record` adds `imported_rows`: the lines and the correction state of the imported gifts it already lists, by the rules of `public.staff_posted_contribution_rows` for the same caller. The rollback file restores the three functions.
