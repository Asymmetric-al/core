## AL-2687 restricted real photos

| Function                                                                | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.forget_erased_photo_uploads()`                                 | DEFINER  | `postgres` (owner)                      |
| `private.hold_ready_restricted_photo(uuid, uuid)`                       | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.keep_restricted_photo_mark()`                                  | INVOKER  | `postgres` (owner)                      |
| `private.refuse_restricted_photo_use()`                                 | DEFINER  | `postgres` (owner)                      |
| `public.admit_restricted_photo_finalize(uuid)`                          | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.admit_worker_restricted_photo(uuid)`                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_worker_real_photo(uuid, uuid, uuid, text)`                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.start_worker_real_photo_upload(uuid, uuid, bigint, text)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.admit_worker_restricted_photo(uuid, uuid)`                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_worker_real_photo(uuid, uuid, uuid, text)`            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.start_worker_real_photo_upload(uuid, uuid, bigint, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366962_al2687_restricted_real_photo.sql` keeps a worker's real photo as a private image that no other reader of images can reach. Starting an upload and setting or removing the photo need `safety.restrict_publication`. `admit_restricted_photo_finalize` answers true only to the person who started the upload and still has that right. `admit_worker_restricted_photo` answers true only to live staff with Security Clearance or a live grant for that worker, and writes the sensitive-read record in the same call. It answers false to everybody else and then records nothing.

The migration also replaces the bodies of `authz.approved_profile_photo_uses`, `authz.media_asset_candidates`, `private.media_asset_has_live_or_unknown_use`, `public.admit_public_media`, `public.check_cms_media_source`, `public.fail_abandoned_media_uploads`, `public.resolve_signed_in_media_tenant`, `public.resolve_staff_media_access` and `tenant_guard.reveal_worker_identity`. Their signatures, security modes and grantees do not change. The service key gains nothing.
