## Functions added by AL-2671 (engagement privacy and policy hygiene, the editor-image folder)

| Function                                | Security | EXECUTE grantees (exact)            |
| --------------------------------------- | -------- | ----------------------------------- |
| `authz.caller_member_care_tenant_ids()` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270250030000_al2671_editor_images_care_only.sql` adds `authz.caller_member_care_tenant_ids()`: the tenants where the caller holds a live `member_care` staff row in an active tenant under a current staff session. It mirrors `authz.caller_tenant_ids()`, header-free because Storage cannot carry the request headers, with the same marks (STABLE, PARALLEL SAFE, an empty search path). The two write policies of the `document-uploads` editor folder, "editor images owner folder insert" and "editor images owner folder update", keep their tenant segment bound to `authz.caller_tenant_ids()` and also require it among this function's tenants, so they admit only the class whose capability, `care.access`, reaches the uploading editor. It revokes `PUBLIC`, `anon`, `authenticated` and `service_role` by name before granting `authenticated`; `service_role` bypasses row security and needs no call.
