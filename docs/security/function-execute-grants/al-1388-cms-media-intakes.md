## AL-1388 CMS media intakes for Web Studio upload recovery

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

`20270357366675_al1388_cms_media_intakes.sql` lets the uploader start, read and stop a contribution under the selected editing assignment. Only the storage adapter can attest to the downloaded source or acknowledge a library read. An all-null evidence tuple checks admission without attesting to the source. Older uploads without receipts still require the original uploader, live editing rights and matching size and type. The command role may insert only the nine fields supplied at start and update only the failure reason. Registration locks the organization, membership and picture in that order. The transition trigger already holds the picture lock and refuses a conflicting membership or organization change without waiting. Rollback seals the receipts for reapplication.
