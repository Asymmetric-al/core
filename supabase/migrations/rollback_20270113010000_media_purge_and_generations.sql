\set ON_ERROR_STOP on
-- AL-2679 (Media Purge PR 1): standalone fail-closed rollback for
-- 20270113010000_media_purge_and_generations.sql.
--
-- Not a migration: the runner applies only <14 digits>_<name>.sql.
-- Run as postgres only while 20270113010000 is the newest migration applied
-- and no release or media purge job is running:
--   psql "$DB" -X -v ON_ERROR_STOP=1 -f supabase/migrations/rollback_20270113010000_media_purge_and_generations.sql
--
-- Fail-closed preconditions (23514):
--   - any media_assets row has purged_at IS NOT NULL
--   - any media_storage_generations row has state IN ('claimed', 'purged')
--   - any open failure record exists on media_assets, media_storage_generations,
--     media_purge_claims, or media_purge_runs

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_catalog;

DO $locks$
DECLARE
  v_try INTEGER := 0;
BEGIN
  LOOP
    BEGIN
      LOCK TABLE public.media_assets IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.media_uses IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.media_purge_claims IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.media_storage_generations IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.media_purge_runs IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.field_policies IN ROW EXCLUSIVE MODE NOWAIT;
      IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE supabase_migrations.schema_migrations IN EXCLUSIVE MODE NOWAIT';
      END IF;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      v_try := v_try + 1;
      IF v_try >= 40 THEN
        RAISE EXCEPTION 'media_purge_down_busy'
          USING ERRCODE = '55P03',
                DETAIL = 'A live transaction held a media custody table or migration ledger on 40 NOWAIT tries.';
      END IF;
      PERFORM pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.15);
    END;
  END LOOP;
END
$locks$;

DO $refuse$
DECLARE
  v_newer TEXT;
BEGIN
  IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE $q$
      SELECT version
        FROM supabase_migrations.schema_migrations
       WHERE version > '20270113010000'
       ORDER BY version ASC
       LIMIT 1
    $q$ INTO v_newer;
    IF v_newer IS NOT NULL THEN
      RAISE EXCEPTION 'media_purge_down_newer_migration'
        USING ERRCODE = '55000',
              DETAIL = 'A newer migration is recorded: ' || v_newer;
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM public.media_assets WHERE purged_at IS NOT NULL) THEN
    RAISE EXCEPTION 'media_purge_down_purged_history_present'
      USING ERRCODE = '23514',
            DETAIL = 'One or more media_assets rows have purged_at IS NOT NULL; refusing rollback.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.media_storage_generations
     WHERE state IN ('claimed', 'purged')
        OR last_failure_code IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'media_purge_down_claimed_or_failed_generation'
      USING ERRCODE = '23514',
            DETAIL = 'One or more media_storage_generations rows are claimed, purged, or have an open failure; refusing rollback.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.media_assets
     WHERE purge_failure_code IS NOT NULL
        OR purge_failed_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'media_purge_down_open_asset_failure'
      USING ERRCODE = '23514',
            DETAIL = 'One or more media_assets rows carry an open purge failure; refusing rollback.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.media_purge_claims
     WHERE status IN ('claimed', 'failed')
  ) OR EXISTS (
    SELECT 1 FROM public.media_purge_runs
     WHERE status = 'failed'
        OR failure_code IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'media_purge_down_open_claim_or_run_failure'
      USING ERRCODE = '23514',
            DETAIL = 'Open media_purge_claims or failed media_purge_runs rows exist; refusing rollback.';
  END IF;
END
$refuse$;

DROP TRIGGER IF EXISTS media_uses_reject_deleted_or_claimed_trg ON public.media_uses;
DROP TRIGGER IF EXISTS media_assets_before_write_guard_trg ON public.media_assets;

DROP FUNCTION IF EXISTS public.finish_media_purge_run(UUID, TEXT, JSONB, TEXT);
DROP FUNCTION IF EXISTS public.complete_media_purge_claim(UUID, UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.claim_media_staging_sweeps(UUID, INTEGER, UUID);
DROP FUNCTION IF EXISTS public.claim_media_generation_purges(UUID, INTEGER, UUID);
DROP FUNCTION IF EXISTS public.fail_abandoned_media_uploads(UUID, INTEGER);
DROP FUNCTION IF EXISTS public.open_media_purge_run(INTEGER);
DROP FUNCTION IF EXISTS public.resolve_media_finalize_generation(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS public.prepare_media_upload_token(UUID, UUID);
DROP FUNCTION IF EXISTS public.publish_media_finalize(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT);
DROP FUNCTION IF EXISTS private.media_uses_reject_deleted_or_claimed();
DROP FUNCTION IF EXISTS private.media_assets_before_write_guard();
DROP FUNCTION IF EXISTS private.require_active_media_purge_run(UUID);
DROP FUNCTION IF EXISTS private.is_disposable_environment();
DROP FUNCTION IF EXISTS private.media_asset_has_live_or_unknown_use(UUID, UUID);

CREATE OR REPLACE FUNCTION public.declare_media_finalize(
  p_tenant_id UUID,
  p_asset_id UUID,
  p_content_hash TEXT,
  p_master_key TEXT,
  p_variants JSONB,
  p_mime_type TEXT,
  p_byte_size BIGINT,
  p_width INTEGER,
  p_height INTEGER,
  p_now TIMESTAMPTZ DEFAULT pg_catalog.now()
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_row public.media_assets%ROWTYPE;
  v_effective_now TIMESTAMPTZ := COALESCE(p_now, pg_catalog.now());
BEGIN
  IF p_tenant_id IS NULL OR p_asset_id IS NULL OR p_content_hash IS NULL THEN
    RAISE EXCEPTION 'media_finalize: tenant, asset and content_hash are required'
      USING ERRCODE = '22004';
  END IF;

  SELECT *
    INTO v_row
    FROM public.media_assets AS a
   WHERE a.id = p_asset_id
     AND a.tenant_id = p_tenant_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'missing');
  END IF;

  IF v_row.status = 'ready' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'ready',
      'row', pg_catalog.to_jsonb(v_row)
    );
  END IF;

  IF v_row.status <> 'uploading' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'terminal',
      'status', v_row.status
    );
  END IF;

  UPDATE public.media_assets AS a
     SET mime_type = p_mime_type,
         content_hash = p_content_hash,
         master_key = p_master_key,
         variants = p_variants,
         byte_size = p_byte_size,
         width = p_width,
         height = p_height,
         updated_at = v_effective_now
   WHERE a.id = p_asset_id
     AND a.tenant_id = p_tenant_id
     AND a.status = 'uploading'
  RETURNING * INTO v_row;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'declared',
    'row', pg_catalog.to_jsonb(v_row)
  );
END;
$$;

COMMENT ON FUNCTION public.declare_media_finalize(UUID, UUID, TEXT, TEXT, JSONB, TEXT, BIGINT, INTEGER, INTEGER, TIMESTAMPTZ) IS
  'Platform-lane helper (AL-2679, WP6 part 1): row-locks an uploading media asset and durably records content_hash/master_key/variants before Storage writes so mid-finalize tombstones retain canonical keys. EXECUTE for service_role only.';

ALTER FUNCTION public.declare_media_finalize(UUID, UUID, TEXT, TEXT, JSONB, TEXT, BIGINT, INTEGER, INTEGER, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.declare_media_finalize(UUID, UUID, TEXT, TEXT, JSONB, TEXT, BIGINT, INTEGER, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.declare_media_finalize(UUID, UUID, TEXT, TEXT, JSONB, TEXT, BIGINT, INTEGER, INTEGER, TIMESTAMPTZ) TO service_role;

CREATE OR REPLACE FUNCTION public.publish_media_finalize(
  p_tenant_id UUID,
  p_asset_id UUID,
  p_content_hash TEXT,
  p_now TIMESTAMPTZ DEFAULT pg_catalog.now()
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_row public.media_assets%ROWTYPE;
  v_effective_now TIMESTAMPTZ := COALESCE(p_now, pg_catalog.now());
BEGIN
  IF p_tenant_id IS NULL OR p_asset_id IS NULL OR p_content_hash IS NULL THEN
    RAISE EXCEPTION 'media_finalize: tenant, asset and content_hash are required'
      USING ERRCODE = '22004';
  END IF;

  SELECT *
    INTO v_row
    FROM public.media_assets AS a
   WHERE a.id = p_asset_id
     AND a.tenant_id = p_tenant_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'missing');
  END IF;

  IF v_row.status = 'ready' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'ready',
      'row', pg_catalog.to_jsonb(v_row)
    );
  END IF;

  IF v_row.status <> 'uploading' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'terminal',
      'status', v_row.status
    );
  END IF;

  IF v_row.content_hash IS DISTINCT FROM p_content_hash THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'mismatch',
      'status', v_row.status
    );
  END IF;

  UPDATE public.media_assets AS a
     SET status = 'ready',
         updated_at = v_effective_now
   WHERE a.id = p_asset_id
     AND a.tenant_id = p_tenant_id
     AND a.status = 'uploading'
     AND a.content_hash = p_content_hash
  RETURNING * INTO v_row;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'published',
    'row', pg_catalog.to_jsonb(v_row)
  );
END;
$$;

COMMENT ON FUNCTION public.publish_media_finalize(UUID, UUID, TEXT, TIMESTAMPTZ) IS
  'Platform-lane helper (AL-2679, WP6 part 1): atomically transitions a declared uploading row to ready under FOR UPDATE row lock after verified canonical Storage writes. EXECUTE for service_role only.';

ALTER FUNCTION public.publish_media_finalize(UUID, UUID, TEXT, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.publish_media_finalize(UUID, UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.publish_media_finalize(UUID, UUID, TEXT, TIMESTAMPTZ) TO service_role;

DROP TABLE IF EXISTS public.media_purge_claims;
DROP TABLE IF EXISTS public.media_storage_generations;
DROP TABLE IF EXISTS public.media_purge_runs;

DROP INDEX IF EXISTS public.media_assets_staging_sweep_idx;
DROP INDEX IF EXISTS public.media_assets_purge_candidates_idx;
DROP INDEX IF EXISTS public.media_assets_generation_lookup_idx;

ALTER TABLE public.media_assets
  DROP CONSTRAINT IF EXISTS media_assets_purge_failure_code_check,
  DROP CONSTRAINT IF EXISTS media_assets_generation_format_check,
  DROP CONSTRAINT IF EXISTS media_assets_purged_status_check,
  DROP COLUMN IF EXISTS purge_failed_at,
  DROP COLUMN IF EXISTS purge_failure_code,
  DROP COLUMN IF EXISTS staging_swept_at,
  DROP COLUMN IF EXISTS purged_at,
  DROP COLUMN IF EXISTS failed_at,
  DROP COLUMN IF EXISTS upload_token_expires_at,
  DROP COLUMN IF EXISTS generation;

DELETE FROM public.field_policies
 WHERE record_type IN ('media_purge_runs', 'media_storage_generations', 'media_purge_claims')
    OR (
      record_type = 'media_assets'
      AND field_key IN (
        'generation',
        'upload_token_expires_at',
        'failed_at',
        'purged_at',
        'staging_swept_at',
        'purge_failure_code',
        'purge_failed_at'
      )
    );

DO $ledger$
BEGIN
  IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE 'DELETE FROM supabase_migrations.schema_migrations WHERE version = ''20270113010000''';
  END IF;
END
$ledger$;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
