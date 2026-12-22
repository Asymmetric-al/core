## Function replaced by AL-2899 (criterion 3, Member Care stays in Member Care)

| Function                                                                                          | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.crm_relationships_page(uuid, text, text[], text, boolean, integer, integer, timestamptz)` | INVOKER  | `postgres` (owner), `authenticated` |

`20270268040000_al2899_care_leaves_shared_surfaces.sql` replaces
`public.crm_relationships_page` in place, keeping its signature, owner,
security, empty search path and grants. The function no longer reads
`public.member_care_activities`, so no caller sees a Member Care row, count or
label in CRM relationships. Three keys of its report stay as the constant 0
until a later migration removes them, because the release that is running when
the migration applies requires them.

The same migration takes `SELECT`, `INSERT`, `UPDATE` and `DELETE` on
`public.member_care_activities`, `public.member_care_goals`,
`public.member_care_private_notes` and `public.member_care_requirements` from
`service_role`. Care is read on the signed-in caller's token under row security
and written by the `tenant_guard` care commands. No function's EXECUTE grants
changed.
