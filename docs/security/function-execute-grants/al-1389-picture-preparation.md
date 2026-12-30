## AL-1389 Web Studio picture preparation

| Function                                                              | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.guard_picture_preparation()`                                 | DEFINER  | `postgres` (owner)                      |
| `private.picture_manifest(jsonb)`                                     | INVOKER  | `postgres` (owner)                      |
| `private.picture_progress(text,private.cms_media_intakes)`            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.cms_media_preparation(uuid,uuid,uuid,uuid,text,bigint,jsonb)` | DEFINER  | `postgres` (owner), `service_role`      |
| `tenant_guard.cms_media_uploads(uuid,uuid,uuid)`                      | DEFINER  | `tenant_guard` (owner), `authenticated` |

`20270357366673_al1389_picture_preparation.sql` keeps the existing receipt grants. Only the storage adapter can claim an attempt, attest to bytes, declare outputs or complete the attempt. The uploader can see progress through the existing assignment check. Rollback removes the commands and guards after traffic drains and retains proof for reapplication.
