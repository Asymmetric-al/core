## AL-1388 Web Studio upload recovery

| Function                                                                | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.start_cms_media_upload(uuid,uuid,bigint,text,text,jsonb)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.start_cms_media_upload(uuid,uuid,bigint,text,text,jsonb)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.cms_media_uploads(uuid,uuid,uuid)`                        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.cms_media_uploads(uuid,uuid,uuid)`                              | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.abandon_cms_media_upload(uuid,uuid)`                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.abandon_cms_media_upload(uuid,uuid)`                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.guard_cms_media_transition()`                                  | DEFINER  | `postgres` (owner)                      |
| `public.check_cms_media_source(uuid,uuid,uuid,uuid,bigint,text,text)`   | DEFINER  | `postgres` (owner), `service_role`      |
| `public.confirm_cms_media_registration(uuid,uuid,uuid,uuid)`            | DEFINER  | `postgres` (owner), `service_role`      |

`20270357480100_al1388_cms_media_intakes.sql` lets the uploader start, read and stop a contribution under the selected editing assignment. Only the storage adapter can attest to the downloaded source or acknowledge a library read. The trigger checks keyed transitions under the custody lock. Rollback seals the receipts for reapplication.
