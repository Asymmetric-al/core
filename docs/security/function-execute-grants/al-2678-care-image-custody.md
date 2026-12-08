## AL-2678 Member Care image custody

| Function                                                         | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.start_care_media_upload(uuid, text, bigint, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.start_care_media_upload(uuid, text, bigint, text)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.care_image_access(uuid, boolean)`                       | DEFINER  | `postgres` (owner)                      |
| `public.admit_care_media_finalize(uuid)`                         | DEFINER  | `postgres` (owner), `authenticated`     |
| `private.sync_care_image_uses()`                                 | DEFINER  | `postgres` (owner)                      |
| `public.resolve_staff_media_access(uuid)`                        | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.resolve_signed_in_media_tenant(uuid)`                    | DEFINER  | `postgres` (owner), `authenticated`     |
| `authz.media_asset_candidates(uuid)`                             | DEFINER  | `postgres` (owner), `authenticated`     |
| `private.media_asset_has_live_use(uuid, uuid)`                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.media_asset_has_live_or_unknown_use(uuid, uuid)`        | INVOKER  | `postgres` (owner)                      |
| `public.fail_abandoned_media_uploads(uuid, integer)`             | DEFINER  | `postgres` (owner), `service_role`      |

The `20270128010000_wp4b_care_media_custody.sql` migration retains the execution grants on the existing staff and signed-in media readers. `public.start_care_media_upload` forwards `p_tenant_id` directly to `tenant_guard.start_care_media_upload`. The internal `private.care_image_access` helper checks the selected tenant and active Member Care assignment and requires authorship for a private note, serving `public.admit_care_media_finalize` and the care branch of `authz.media_asset_candidates`. The trigger registers image uses with the tenant, author, purpose and readiness of the parent write.
