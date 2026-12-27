## AL-2671 staff readers name a worker from the Party (foundation review FR-35)

| Function                                                                                          | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.member_care_directory_rows(uuid, uuid, integer)`                                          | DEFINER  | `postgres` (owner), `authenticated` |
| `public.admin_missionary_directory_rows(integer, integer)`                                        | DEFINER  | `postgres` (owner), `authenticated` |
| `public.crm_relationships_page(uuid, text, text[], text, boolean, integer, integer, timestamptz)` | INVOKER  | `postgres` (owner), `authenticated` |

Migration `20270357290000_al2671_staff_worker_names.sql` replaces the three functions in place as their owner. Signatures, returned columns, marks and grants do not change, and the migration issues no function grant or revoke. A standard or sensitive worker is named by the Party's `display_name`, with or without a login. A worker at any other level is named by the public alias, or "Name withheld" without one, and has no `full_name`. The rollback file restores the earlier bodies and comment with the same grants.
