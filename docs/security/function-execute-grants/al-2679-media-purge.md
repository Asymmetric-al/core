## AL-2679 media purge and generation custody

| Function                                                                                                    | Security | EXECUTE grantees (exact)           |
| ----------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.is_disposable_environment()`                                                                       | INVOKER  | `postgres` (owner)                 |
| `private.media_asset_has_live_or_unknown_use(uuid, uuid)`                                                   | INVOKER  | `postgres` (owner)                 |
| `private.require_active_media_purge_run(uuid)`                                                              | INVOKER  | `postgres` (owner)                 |
| `private.media_assets_before_write_guard()`                                                                 | DEFINER  | `postgres` (owner)                 |
| `private.media_uses_reject_deleted_or_claimed()`                                                            | DEFINER  | `postgres` (owner)                 |
| `public.prepare_media_upload_token(uuid, uuid)`                                                             | DEFINER  | `postgres` (owner), `service_role` |
| `public.resolve_media_finalize_generation(uuid, uuid, text)`                                                | DEFINER  | `postgres` (owner), `service_role` |
| `public.declare_media_finalize(uuid, uuid, text, text, jsonb, text, bigint, integer, integer, timestamptz)` | DEFINER  | `postgres` (owner), `service_role` |
| `public.publish_media_finalize(uuid, uuid, text, timestamptz, text)`                                        | DEFINER  | `postgres` (owner), `service_role` |
| `public.open_media_purge_run(integer)`                                                                      | DEFINER  | `postgres` (owner), `service_role` |
| `public.fail_abandoned_media_uploads(uuid, integer)`                                                        | DEFINER  | `postgres` (owner), `service_role` |
| `public.claim_media_generation_purges(uuid, integer, uuid)`                                                 | DEFINER  | `postgres` (owner), `service_role` |
| `public.claim_media_staging_sweeps(uuid, integer, uuid)`                                                    | DEFINER  | `postgres` (owner), `service_role` |
| `public.complete_media_purge_claim(uuid, uuid, text, text)`                                                 | DEFINER  | `postgres` (owner), `service_role` |
| `public.finish_media_purge_run(uuid, text, jsonb, text)`                                                    | DEFINER  | `postgres` (owner), `service_role` |

`20270113010000_media_purge_and_generations.sql` adds `postgres`-owned `SECURITY DEFINER` platform-lane RPCs (`SET search_path = ''`) for DB-clock upload token expiry, generation-fenced finalization, abandoned-upload failure, delayed generation purge, and staging sweep, granting `EXECUTE` to `service_role` only and adding zero table or column write grants to `service_role`, `authenticated`, or `anon`. `declare_media_finalize` and `publish_media_finalize` change from `SECURITY INVOKER` (`20261123020000`) to `postgres`-owned `SECURITY DEFINER` (`SET search_path = ''`, `EXECUTE` for `service_role` only) so they can lock and write the zero-grant `public.media_storage_generations` table without adding any table or column write grants to `service_role`, while enforcing generation fencing (`p_expected_master_key`) and variant key prefix validation. The two private triggers enforce DB-clock `failed_at`, status immutability on `deleted`/claimed/purged rows without custom GUCs, and `media_uses` insertion refusal on deleted/failed/claimed/purged assets.

Publication and an idempotent ready response both require the verified content hash and master key. A four-argument call (or an explicit null fifth argument) verifies the legacy `<tenant>/<hash>` key. A different key returns `mismatch`, which the API maps to a retryable HTTP 409.
