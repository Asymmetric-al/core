## AL-2671 monthly commitments

| Function                                                                                          | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.staff_monthly_gifts()`                                                                    | DEFINER  | `postgres` (owner), `authenticated` |
| `public.crm_relationships_page(uuid, text, text[], text, boolean, integer, integer, timestamptz)` | INVOKER  | `postgres` (owner), `authenticated` |
| `public.staff_crm_person_record(uuid, integer)`                                                   | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357364356_al2671_monthly_commitments.sql` adds the first, owned by `postgres` with `SET search_path = ''` and revoked by name from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard` before the one grant. It is on `AUTHENTICATED_DEFINERS`.

It takes no argument. It answers staff who hold `contributions.view_detail`, and gives the donor id only where `tenant_guard.staff_recurring_commitments` gives it to the same caller.

The other two change in place, with the same signature and grants. The rollback file restores their earlier bodies and drops the new function.
