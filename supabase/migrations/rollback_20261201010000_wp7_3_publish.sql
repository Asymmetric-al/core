\set ON_ERROR_STOP on
-- AL-2680 (WP7 pull request 3, "Publish"): standalone rollback for both
-- 20261201010000_wp7_3_publish_tables.sql and
-- 20261201010100_wp7_3_publish_commands.sql.
--
-- Not a migration: the runner applies only files named <14 digits>_<name>.sql,
-- and this file is never applied by it. An operator's last resort, only after
-- the prior release build is back, only while 20261201010100 is the newest
-- migration applied, and only when no release job and no preview rebuild is
-- running and none can start: the coordinator holds releases for its length.
-- A release commits the Up and only then does its CLI write the ledger row; a
-- rollback started between the two finds no row to delete, and the CLI then
-- records a version whose schema is gone, so the next release skips it. Run it
-- as postgres by this command line, never pasted into an interactive session:
--   psql "$DB" -X -v ON_ERROR_STOP=1 -f supabase/migrations/rollback_20261201010000_wp7_3_publish.sql
-- The file also sets ON_ERROR_STOP itself: any refusal or error ends psql at
-- once with a non-zero status, and nothing after it runs.
--
-- Destructive impact (plain words): when admitted, this script destroys the
-- publish tables site_release_heads, site_releases, publish_intents, and
-- publication_reach_defaults with all their rows, drops media_uses.release_id,
-- removes all publish commands, readers, helpers and withdrawal triggers,
-- restores pre-PR3 tenant_guard.delete_media_asset and public.funds grants,
-- and removes versions 20261201010000 and 20261201010100 from
-- supabase_migrations.schema_migrations in the same transaction so a future
-- release applies them again.
--
-- Refusals (before any schema or data change):
--   - 55P03 wp7_3_publish_down_busy: any required table or the migration ledger
--     was held by another transaction on each of 40 NOWAIT tries.
--   - 55000 wp7_3_publish_down_refused: a migration newer than 20261201010100
--     is recorded in supabase_migrations.schema_migrations.
--   - 23514 wp7_3_publish_down_live_media_uses: EXISTS (SELECT 1 FROM
--     public.media_uses WHERE release_id IS NOT NULL).
--   - 23514 wp7_3_publish_down_contained_media: EXISTS (SELECT 1 FROM
--     public.media_assets WHERE status = 'contained').

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_catalog;

-- 0. Every lock at once or none, never waiting while holding one.
DO $locks$
DECLARE
  v_try INTEGER := 0;
BEGIN
  LOOP
    BEGIN
      LOCK TABLE public.parties IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE private.party_restricted IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.profiles IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.ministry_profile_revisions IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.funds IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.account_links IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.missionaries IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.media_uses IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.media_assets IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.tenants IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.sites IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.field_policies IN ROW EXCLUSIVE MODE NOWAIT;
      IF pg_catalog.to_regclass('public.site_release_heads') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE public.site_release_heads IN ACCESS EXCLUSIVE MODE NOWAIT';
      END IF;
      IF pg_catalog.to_regclass('public.site_releases') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE public.site_releases IN ACCESS EXCLUSIVE MODE NOWAIT';
      END IF;
      IF pg_catalog.to_regclass('public.publish_intents') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE public.publish_intents IN ACCESS EXCLUSIVE MODE NOWAIT';
      END IF;
      IF pg_catalog.to_regclass('public.publication_reach_defaults') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE public.publication_reach_defaults IN ACCESS EXCLUSIVE MODE NOWAIT';
      END IF;
      IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE supabase_migrations.schema_migrations IN EXCLUSIVE MODE NOWAIT';
      END IF;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      v_try := v_try + 1;
      IF v_try >= 40 THEN
        RAISE EXCEPTION 'wp7_3_publish_down_busy'
          USING ERRCODE = '55P03',
                DETAIL = 'A live transaction held a table or the migration ledger on each of 40 tries; no lock is held and nothing changed.',
                HINT = 'Run the rollback file again once no conflicting transaction is active.';
      END IF;
      PERFORM pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.15);
    END;
  END LOOP;
END
$locks$;

-- 1. Precondition refusals before any change.
DO $refuse$
DECLARE
  v_later TEXT;
  v_has_live_uses BOOLEAN := FALSE;
BEGIN
  IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE 'SELECT pg_catalog.max(version) FROM supabase_migrations.schema_migrations WHERE version > ''20261201010100'''
      INTO v_later;
    IF v_later IS NOT NULL THEN
      RAISE EXCEPTION 'wp7_3_publish_down_refused'
        USING ERRCODE = '55000',
              DETAIL = pg_catalog.format('A later migration is applied (%s); this rollback is only for 20261201010100 as the newest.', v_later);
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'media_uses'
       AND column_name = 'release_id'
  ) THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.media_uses WHERE release_id IS NOT NULL)'
      INTO v_has_live_uses;
    IF v_has_live_uses THEN
      RAISE EXCEPTION 'wp7_3_publish_down_live_media_uses'
        USING ERRCODE = '23514',
              DETAIL = 'Live release media_uses rows still reference site_releases (media_uses.release_id IS NOT NULL); refusing rollback.';
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM public.media_assets WHERE status = 'contained') THEN
    RAISE EXCEPTION 'wp7_3_publish_down_contained_media'
      USING ERRCODE = '23514',
            DETAIL = 'One or more media_assets rows have status = ''contained''; refusing rollback before restoring pre-PR3 status check.';
  END IF;
END
$refuse$;

-- 2. Undo 20261201010100_wp7_3_publish_commands.sql.
DROP FUNCTION public.contain_media_asset(UUID, UUID, TEXT);
DROP FUNCTION public.reveal_site_release(UUID, UUID, TEXT);
DROP FUNCTION public.withdraw_site_release(UUID, UUID, TEXT, UUID, TEXT, TEXT);
DROP FUNCTION public.fulfil_site_publish(UUID, UUID, UUID, TEXT, JSONB, UUID[], UUID[], UUID[], UUID, TIMESTAMPTZ, JSONB, TEXT, UUID[], UUID[], TEXT[], TEXT[]);
DROP FUNCTION public.request_site_publish(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID, UUID[], UUID[], UUID, TIMESTAMPTZ, TEXT, TEXT, UUID[], UUID[], TEXT[], TEXT[], JSONB, JSONB);
DROP FUNCTION public.set_publication_reach_default(UUID, TEXT, TEXT);
DROP FUNCTION public.web_studio_publish_hold(UUID, TEXT, UUID);
DROP FUNCTION public.web_studio_live_site_pages(UUID, UUID, TEXT);
DROP FUNCTION public.web_studio_publish_hosts(UUID);
DROP FUNCTION public.web_studio_fund_subject(UUID, UUID);
DROP FUNCTION public.web_studio_missionary_subject(UUID, UUID);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.contain_media_asset(UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.reveal_site_release(UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.withdraw_site_release(UUID, UUID, TEXT, UUID, TEXT, TEXT);
DROP FUNCTION tenant_guard.fulfil_site_publish(UUID, UUID, UUID, UUID, TEXT, JSONB, UUID[], UUID[], UUID[], UUID, TIMESTAMPTZ, JSONB, TEXT, UUID[], UUID[], TEXT[], TEXT[]);
DROP FUNCTION tenant_guard.request_site_publish(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID, UUID[], UUID[], UUID, TIMESTAMPTZ, TEXT, TEXT, UUID[], UUID[], TEXT[], TEXT[], JSONB, JSONB);
DROP FUNCTION tenant_guard.set_publication_reach_default(UUID, TEXT, TEXT);

CREATE OR REPLACE FUNCTION tenant_guard.delete_media_asset(
  p_tenant_id UUID,
  p_asset_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_member_user_id UUID;
  v_member_tenant_id UUID;
  v_member_active BOOLEAN;
  v_member_revoked_at TIMESTAMPTZ;
  v_member_found BOOLEAN;
  v_asset_found BOOLEAN;
  v_now TIMESTAMPTZ;
  v_purge_after TIMESTAMPTZ;
  v_existing_id UUID;
  v_existing_status TEXT;
  v_existing_deleted_at TIMESTAMPTZ;
  v_existing_purge_after TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'web_studio.edit');

  IF p_asset_id IS NULL THEN
    RAISE EXCEPTION 'media_delete: asset id is required'
      USING ERRCODE = '22004';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_member_user_id, v_member_tenant_id, v_member_active, v_member_revoked_at
    FROM authz.memberships AS m
   WHERE m.id = v_ctx.assignment_id
     AND m.tenant_id = v_ctx.tenant_id
     FOR SHARE;
  v_member_found := FOUND;

  SELECT a.id, a.status, a.deleted_at, a.purge_after
    INTO v_existing_id, v_existing_status, v_existing_deleted_at, v_existing_purge_after
    FROM public.media_assets AS a
   WHERE a.id = p_asset_id
     AND a.tenant_id = v_ctx.tenant_id
     AND NOT EXISTS (
       SELECT 1 FROM public.ministry_media_uploads AS upload
        WHERE upload.tenant_id = a.tenant_id AND upload.asset_id = a.id
     )
     FOR UPDATE;
  v_asset_found := FOUND;

  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  IF NOT v_member_found
     OR v_member_user_id IS DISTINCT FROM v_ctx.actor_id
     OR v_member_tenant_id IS DISTINCT FROM v_ctx.tenant_id
     OR NOT COALESCE(v_member_active, false)
     OR v_member_revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment is not a live assignment of the caller in this tenant'
      USING ERRCODE = '42501';
  END IF;

  IF NOT ('web_studio.edit' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;

  IF NOT v_asset_found THEN
    RAISE EXCEPTION 'media_delete: media asset not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_existing_status = 'deleted' THEN
    RETURN pg_catalog.jsonb_build_object(
      'asset_id', v_existing_id,
      'tenant_id', v_ctx.tenant_id,
      'status', 'deleted',
      'deleted_at', v_existing_deleted_at,
      'purge_after', v_existing_purge_after,
      'already_deleted', true
    );
  END IF;

  v_now := pg_catalog.now();
  v_purge_after := v_now + INTERVAL '35 days';

  UPDATE public.media_assets AS a
     SET status = 'deleted',
         deleted_at = v_now,
         purge_after = v_purge_after,
         updated_at = v_now
   WHERE a.id = p_asset_id
     AND a.tenant_id = v_ctx.tenant_id;

  RETURN pg_catalog.jsonb_build_object(
    'asset_id', p_asset_id,
    'tenant_id', v_ctx.tenant_id,
    'status', 'deleted',
    'deleted_at', v_now,
    'purge_after', v_purge_after,
    'already_deleted', false
  );
END;
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP TRIGGER missionaries_withdraw_site_releases ON public.missionaries;
DROP TRIGGER account_links_withdraw_site_releases ON public.account_links;
DROP TRIGGER funds_withdraw_site_releases ON public.funds;
DROP TRIGGER ministry_profile_revisions_withdraw_site_releases ON public.ministry_profile_revisions;
DROP TRIGGER profiles_withdraw_site_releases ON public.profiles;
DROP TRIGGER party_restricted_withdraw_site_releases ON private.party_restricted;
DROP TRIGGER parties_withdraw_site_releases ON public.parties;

DROP FUNCTION private.withdraw_site_releases_on_missionary_link();
DROP FUNCTION private.withdraw_site_releases_on_account_link();
DROP FUNCTION private.withdraw_site_releases_on_fund_name();
DROP FUNCTION private.withdraw_site_releases_on_profile_revision();
DROP FUNCTION private.withdraw_site_releases_on_profile_name();
DROP FUNCTION private.withdraw_site_releases_on_party_restricted();
DROP FUNCTION private.withdraw_restricted_site_releases();
DROP FUNCTION private.withdraw_site_releases_for_parties(UUID, UUID[], BOOLEAN);
DROP FUNCTION private.screen_publish_withheld_names(UUID, TEXT, JSONB, JSONB);
DROP FUNCTION private.extract_release_screened_text(TEXT, JSONB);
DROP FUNCTION private.extract_screened_entries(TEXT, TEXT, JSONB);
DROP FUNCTION private.walk_screened_json(TEXT, INTEGER, TEXT, JSONB);
DROP FUNCTION private.walk_lexical_screened(JSONB);
DROP FUNCTION private.lexical_inline_text(JSONB);
DROP FUNCTION private.withheld_folded_names_for_parties(UUID, UUID[]);
DROP FUNCTION private.screened_address_lines(TEXT);
DROP FUNCTION private.web_address_segment_for_screening(TEXT);
DROP FUNCTION private.fold_name_for_screening(TEXT);
DROP FUNCTION private.resolve_referenced_page_targets(UUID, UUID, TEXT, TEXT[]);
DROP FUNCTION private.extract_core_links_from_body(UUID, JSONB);
DROP FUNCTION private.is_core_publish_host(UUID, TEXT);
DROP FUNCTION private.media_asset_has_live_use(UUID, UUID);
DROP FUNCTION private.check_publish_worker_safety(UUID, UUID[], UUID[], TEXT);
DROP FUNCTION private.normalize_site_page_path(TEXT);

-- 3. Undo 20261201010000_wp7_3_publish_tables.sql.
DELETE FROM public.field_policies
 WHERE record_type IN (
         'publication_reach_defaults',
         'publish_intents',
         'site_releases',
         'site_release_heads'
       )
    OR (record_type = 'media_uses' AND field_key = 'release_id');

REVOKE SELECT (missionary_id, system_purpose) ON TABLE public.funds FROM tenant_guard;

ALTER TABLE public.media_assets
  DROP CONSTRAINT media_assets_status_check,
  ADD CONSTRAINT media_assets_status_check
    CHECK (status IN ('uploading', 'ready', 'failed', 'deleted')),
  DROP CONSTRAINT media_assets_ready_fields_check,
  ADD CONSTRAINT media_assets_ready_fields_check CHECK (
    status <> 'ready'
    OR (
      mime_type IS NOT NULL
      AND content_hash IS NOT NULL
      AND master_key IS NOT NULL
      AND byte_size IS NOT NULL
      AND width IS NOT NULL
      AND height IS NOT NULL
    )
  );

DROP INDEX public.media_uses_release_idx;
ALTER TABLE public.media_uses
  DROP CONSTRAINT media_uses_release_once,
  DROP CONSTRAINT media_use_subject,
  ADD CONSTRAINT media_use_subject CHECK (
    (profile_revision_id IS NULL AND post_id IS NOT NULL AND content_version IS NOT NULL)
    OR (profile_revision_id IS NOT NULL AND post_id IS NULL AND content_version IS NULL)
  ),
  DROP CONSTRAINT media_uses_release_fkey,
  DROP COLUMN release_id;

DROP TABLE public.site_release_heads;
DROP TABLE public.site_releases;
DROP TABLE public.publish_intents;
DROP TABLE public.publication_reach_defaults;

-- 4. Remove both versions from the migration ledger in the same transaction.
DO $ledger$
BEGIN
  IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE 'DELETE FROM supabase_migrations.schema_migrations WHERE version IN (''20261201010000'', ''20261201010100'')';
  END IF;
END
$ledger$;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
