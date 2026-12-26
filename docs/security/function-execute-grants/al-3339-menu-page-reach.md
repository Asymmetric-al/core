## AL-3339 Web Studio menu publication reach

| Function                                                                                                                                                                     | Security | EXECUTE grantees (exact)               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.fulfil_site_publish(uuid, uuid, uuid, uuid, text, jsonb, uuid[], uuid[], uuid[], uuid, timestamptz, jsonb, text, uuid[], uuid[], text[], text[], timestamptz)` | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270357369030_al3339_menu_page_reach.sql` replaces the fulfil command in place. Under the Site publish lock it refuses a new menu that links to a Shared by link page, including a page in the same publish. The signature, owner, search path and grants stay the same. The rollback removes this check and preserves the same grants.
