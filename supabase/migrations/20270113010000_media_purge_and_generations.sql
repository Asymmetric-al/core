-- AL-2679 (Media Purge PR 1): delayed media purge, abandoned-upload sweep,
-- generation-key Storage fencing, and #2773 variant-bytes custody metadata.
--
-- Apply this migration before promoting the application build. All new columns
-- on public.media_assets are nullable (expand-only) and existing 10-argument
-- declare_media_finalize / 4-argument publish_media_finalize signatures stay
-- compatible while adding generation fencing and DB-clock timestamps.
--
-- Locks acquired:
--   - ACCESS EXCLUSIVE on public.media_assets (ADD COLUMN, CHECK, trigger)
--   - SHARE ROW EXCLUSIVE on public.media_uses (BEFORE INSERT trigger)
--   - SHARE ROW EXCLUSIVE on public.tenants (FK from new custody tables)
--   - ROW EXCLUSIVE on public.field_policies (5xcols baseline rows)
-- A lock or statement timeout rolls back the whole transaction.
--
-- Recovery:
--   SELECT EXISTS (
--     SELECT 1 FROM information_schema.columns
--      WHERE table_schema = 'public'
--        AND table_name = 'media_assets'
--        AND column_name = 'purged_at'
--   ) AND to_regclass('public.media_purge_runs') IS NOT NULL
--     AND to_regclass('public.media_storage_generations') IS NOT NULL
--     AND to_regclass('public.media_purge_claims') IS NOT NULL AS committed;
--
-- Down: standalone executable rollback file (never applied by the migration
-- runner), failing closed (23514) if any asset has purged_at IS NOT NULL,
-- any generation is claimed/purged, or any failure record is open:
--   psql "$DB" -X -v ON_ERROR_STOP=1 -f supabase/migrations/rollback_20270113010000_media_purge_and_generations.sql

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.media_assets
  ADD COLUMN generation TEXT,
  ADD COLUMN upload_token_expires_at TIMESTAMPTZ,
  ADD COLUMN failed_at TIMESTAMPTZ,
  ADD COLUMN purged_at TIMESTAMPTZ,
  ADD COLUMN staging_swept_at TIMESTAMPTZ,
  ADD COLUMN purge_failure_code TEXT,
  ADD COLUMN purge_failed_at TIMESTAMPTZ,
  ADD CONSTRAINT media_assets_purged_status_check CHECK (
    purged_at IS NULL OR status IN ('deleted', 'failed')
  ),
  ADD CONSTRAINT media_assets_generation_format_check CHECK (
    generation IS NULL
    OR generation ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ),
  ADD CONSTRAINT media_assets_purge_failure_code_check CHECK (
    purge_failure_code IS NULL
    OR purge_failure_code ~ '^[a-z0-9_]{1,64}$'
  );

UPDATE public.media_assets
   SET failed_at = updated_at
 WHERE status = 'failed'
   AND failed_at IS NULL;

CREATE INDEX media_assets_generation_lookup_idx
  ON public.media_assets (tenant_id, content_hash, COALESCE(generation, ''))
  WHERE content_hash IS NOT NULL;

CREATE INDEX media_assets_purge_candidates_idx
  ON public.media_assets (status, purge_after)
  WHERE purged_at IS NULL AND status IN ('deleted', 'failed');

CREATE INDEX media_assets_staging_sweep_idx
  ON public.media_assets (status, upload_token_expires_at, created_at)
  WHERE staging_swept_at IS NULL;

CREATE TABLE public.media_purge_runs (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  fencing_token UUID NOT NULL UNIQUE DEFAULT pg_catalog.gen_random_uuid(),
  started_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  expires_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'completed', 'failed')),
  scanned_count INTEGER NOT NULL DEFAULT 0 CHECK (scanned_count >= 0),
  purged_count INTEGER NOT NULL DEFAULT 0 CHECK (purged_count >= 0),
  skipped_live_use_count INTEGER NOT NULL DEFAULT 0 CHECK (skipped_live_use_count >= 0),
  skipped_shared_count INTEGER NOT NULL DEFAULT 0 CHECK (skipped_shared_count >= 0),
  abandoned_failed_count INTEGER NOT NULL DEFAULT 0 CHECK (abandoned_failed_count >= 0),
  declared_failed_purged_count INTEGER NOT NULL DEFAULT 0 CHECK (declared_failed_purged_count >= 0),
  staging_swept_count INTEGER NOT NULL DEFAULT 0 CHECK (staging_swept_count >= 0),
  failed_storage_calls INTEGER NOT NULL DEFAULT 0 CHECK (failed_storage_calls >= 0),
  failure_code TEXT
    CHECK (failure_code IS NULL OR failure_code ~ '^[a-z0-9_]{1,64}$'),
  CONSTRAINT media_purge_runs_expires_after_start_check CHECK (expires_at > started_at)
);

ALTER TABLE public.media_purge_runs OWNER TO postgres;
ALTER TABLE public.media_purge_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_purge_runs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.media_purge_runs FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TABLE public.media_storage_generations (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  content_hash TEXT NOT NULL,
  generation TEXT NOT NULL DEFAULT '',
  master_key TEXT NOT NULL,
  variants JSONB NOT NULL DEFAULT '{}'::jsonb,
  state TEXT NOT NULL DEFAULT 'active'
    CHECK (state IN ('active', 'claimed', 'purged')),
  claimed_by_run_id UUID REFERENCES public.media_purge_runs (id) ON DELETE RESTRICT,
  claimed_at TIMESTAMPTZ,
  purged_at TIMESTAMPTZ,
  last_failure_code TEXT
    CHECK (last_failure_code IS NULL OR last_failure_code ~ '^[a-z0-9_]{1,64}$'),
  last_failed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT media_storage_generations_unique_key UNIQUE (tenant_id, content_hash, generation),
  CONSTRAINT media_storage_generations_generation_format_check CHECK (
    generation = ''
    OR generation ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  )
);

CREATE INDEX media_storage_generations_state_idx
  ON public.media_storage_generations (state, tenant_id)
  WHERE state IN ('active', 'claimed');

ALTER TABLE public.media_storage_generations OWNER TO postgres;
ALTER TABLE public.media_storage_generations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_storage_generations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.media_storage_generations FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

INSERT INTO public.media_storage_generations (
  tenant_id,
  content_hash,
  generation,
  master_key,
  variants,
  state
)
SELECT DISTINCT ON (a.tenant_id, a.content_hash, COALESCE(a.generation, ''))
  a.tenant_id,
  a.content_hash,
  COALESCE(a.generation, ''),
  a.master_key,
  COALESCE(a.variants, '{}'::jsonb),
  'active'
FROM public.media_assets AS a
WHERE a.content_hash IS NOT NULL
  AND a.master_key IS NOT NULL
ORDER BY a.tenant_id, a.content_hash, COALESCE(a.generation, ''), a.created_at ASC
ON CONFLICT (tenant_id, content_hash, generation) DO NOTHING;

CREATE TABLE public.media_purge_claims (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES public.media_purge_runs (id) ON DELETE RESTRICT,
  claim_kind TEXT NOT NULL CHECK (claim_kind IN ('generation', 'staging')),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  generation_id UUID REFERENCES public.media_storage_generations (id) ON DELETE RESTRICT,
  asset_id UUID REFERENCES public.media_assets (id) ON DELETE RESTRICT,
  storage_keys JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'claimed'
    CHECK (status IN ('claimed', 'completed', 'failed')),
  failure_code TEXT
    CHECK (failure_code IS NULL OR failure_code ~ '^[a-z0-9_]{1,64}$'),
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  completed_at TIMESTAMPTZ,
  CONSTRAINT media_purge_claims_target_check CHECK (
    (claim_kind = 'generation' AND generation_id IS NOT NULL AND asset_id IS NULL)
    OR (claim_kind = 'staging' AND asset_id IS NOT NULL AND generation_id IS NULL)
  )
);

CREATE INDEX media_purge_claims_run_status_idx
  ON public.media_purge_claims (run_id, status);

ALTER TABLE public.media_purge_claims OWNER TO postgres;
ALTER TABLE public.media_purge_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_purge_claims FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.media_purge_claims FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

INSERT INTO public.field_policies (
  record_type,
  field_key,
  surface,
  visible,
  editable,
  exportable,
  sensitivity_category
)
SELECT
  fields.record_type,
  fields.field_key,
  surface,
  FALSE,
  FALSE,
  FALSE,
  fields.category::public.field_sensitivity_category
FROM (
  VALUES
    ('media_assets', 'generation', 'public'),
    ('media_assets', 'upload_token_expires_at', 'internal'),
    ('media_assets', 'failed_at', 'financial'),
    ('media_assets', 'purged_at', 'internal'),
    ('media_assets', 'staging_swept_at', 'internal'),
    ('media_assets', 'purge_failure_code', 'internal'),
    ('media_assets', 'purge_failed_at', 'internal'),
    ('media_purge_runs', 'id', 'internal'),
    ('media_purge_runs', 'fencing_token', 'internal'),
    ('media_purge_runs', 'started_at', 'internal'),
    ('media_purge_runs', 'expires_at', 'internal'),
    ('media_purge_runs', 'finished_at', 'internal'),
    ('media_purge_runs', 'status', 'care'),
    ('media_purge_runs', 'scanned_count', 'internal'),
    ('media_purge_runs', 'purged_count', 'internal'),
    ('media_purge_runs', 'skipped_live_use_count', 'internal'),
    ('media_purge_runs', 'skipped_shared_count', 'internal'),
    ('media_purge_runs', 'abandoned_failed_count', 'internal'),
    ('media_purge_runs', 'declared_failed_purged_count', 'internal'),
    ('media_purge_runs', 'staging_swept_count', 'internal'),
    ('media_purge_runs', 'failed_storage_calls', 'internal'),
    ('media_purge_runs', 'failure_code', 'internal'),
    ('media_storage_generations', 'id', 'internal'),
    ('media_storage_generations', 'tenant_id', 'internal'),
    ('media_storage_generations', 'content_hash', 'internal'),
    ('media_storage_generations', 'generation', 'public'),
    ('media_storage_generations', 'master_key', 'internal'),
    ('media_storage_generations', 'variants', 'internal'),
    ('media_storage_generations', 'state', 'public'),
    ('media_storage_generations', 'claimed_by_run_id', 'internal'),
    ('media_storage_generations', 'claimed_at', 'internal'),
    ('media_storage_generations', 'purged_at', 'internal'),
    ('media_storage_generations', 'last_failure_code', 'internal'),
    ('media_storage_generations', 'last_failed_at', 'internal'),
    ('media_storage_generations', 'created_at', 'internal'),
    ('media_purge_claims', 'id', 'internal'),
    ('media_purge_claims', 'run_id', 'internal'),
    ('media_purge_claims', 'claim_kind', 'internal'),
    ('media_purge_claims', 'tenant_id', 'internal'),
    ('media_purge_claims', 'generation_id', 'internal'),
    ('media_purge_claims', 'asset_id', 'internal'),
    ('media_purge_claims', 'storage_keys', 'internal'),
    ('media_purge_claims', 'status', 'care'),
    ('media_purge_claims', 'failure_code', 'internal'),
    ('media_purge_claims', 'claimed_at', 'internal'),
    ('media_purge_claims', 'completed_at', 'financial')
) AS fields (record_type, field_key, category)
CROSS JOIN pg_catalog.unnest(
  ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']
) AS surface;

CREATE OR REPLACE FUNCTION private.media_asset_has_live_or_unknown_use(
  p_tenant_id UUID,
  p_asset_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.media_asset_has_live_use(p_tenant_id, p_asset_id)
    OR EXISTS (
      SELECT 1
        FROM public.media_uses AS u
       WHERE u.tenant_id = p_tenant_id
         AND u.asset_id = p_asset_id
         AND u.post_id IS NULL
         AND u.profile_revision_id IS NULL
         AND u.release_id IS NULL
    );
$$;

ALTER FUNCTION private.media_asset_has_live_or_unknown_use(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.media_asset_has_live_or_unknown_use(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION private.is_disposable_environment()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM platform.environment AS e
     WHERE e.kind = 'disposable'
  );
$$;

ALTER FUNCTION private.is_disposable_environment() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.is_disposable_environment() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION private.require_active_media_purge_run(
  p_fencing_token UUID
)
RETURNS public.media_purge_runs
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_run public.media_purge_runs%ROWTYPE;
BEGIN
  IF p_fencing_token IS NULL THEN
    RAISE EXCEPTION 'media_purge_run_token_stale'
      USING ERRCODE = '40001';
  END IF;

  SELECT *
    INTO v_run
    FROM public.media_purge_runs AS r
   WHERE r.fencing_token = p_fencing_token
     AND r.status = 'running'
     AND r.expires_at > pg_catalog.clock_timestamp()
     FOR KEY SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'media_purge_run_token_stale'
      USING ERRCODE = '40001';
  END IF;

  RETURN v_run;
END;
$$;

ALTER FUNCTION private.require_active_media_purge_run(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.require_active_media_purge_run(UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION private.media_assets_before_write_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'failed' AND NEW.failed_at IS NULL THEN
      NEW.failed_at := pg_catalog.clock_timestamp();
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status = 'failed' AND OLD.status IS DISTINCT FROM 'failed' THEN
    NEW.failed_at := COALESCE(OLD.failed_at, pg_catalog.clock_timestamp());
  END IF;

  IF OLD.purged_at IS NOT NULL AND NEW.purged_at IS NULL THEN
    RAISE EXCEPTION 'media_asset_status_immutable'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status = 'failed' AND NEW.status = 'deleted' THEN
      IF OLD.purged_at IS NOT NULL THEN
        NEW.purged_at := OLD.purged_at;
      ELSIF OLD.content_hash IS NOT NULL THEN
        IF EXISTS (
          SELECT 1
            FROM public.media_storage_generations AS g
           WHERE g.tenant_id = OLD.tenant_id
             AND g.content_hash = OLD.content_hash
             AND g.generation = COALESCE(OLD.generation, '')
             AND g.state = 'claimed'
        ) THEN
          RAISE EXCEPTION 'media_asset_purge_in_progress'
            USING ERRCODE = '55P03';
        END IF;
        IF EXISTS (
          SELECT 1
            FROM public.media_storage_generations AS g
           WHERE g.tenant_id = OLD.tenant_id
             AND g.content_hash = OLD.content_hash
             AND g.generation = COALESCE(OLD.generation, '')
             AND g.state = 'purged'
        ) THEN
          NEW.purged_at := COALESCE(OLD.purged_at, pg_catalog.clock_timestamp());
        END IF;
      END IF;
    ELSIF OLD.status = 'deleted'
       OR OLD.purged_at IS NOT NULL
       OR (
         OLD.content_hash IS NOT NULL
         AND EXISTS (
           SELECT 1
             FROM public.media_storage_generations AS g
            WHERE g.tenant_id = OLD.tenant_id
              AND g.content_hash = OLD.content_hash
              AND g.generation = COALESCE(OLD.generation, '')
              AND g.state IN ('claimed', 'purged')
         )
       ) THEN
      RAISE EXCEPTION 'media_asset_status_immutable'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.media_assets_before_write_guard() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.media_assets_before_write_guard() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER media_assets_before_write_guard_trg
  BEFORE INSERT OR UPDATE ON public.media_assets
  FOR EACH ROW
  EXECUTE FUNCTION private.media_assets_before_write_guard();

CREATE OR REPLACE FUNCTION private.media_uses_reject_deleted_or_claimed()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_asset public.media_assets%ROWTYPE;
BEGIN
  SELECT *
    INTO v_asset
    FROM public.media_assets AS a
   WHERE a.tenant_id = NEW.tenant_id
     AND a.id = NEW.asset_id
     FOR SHARE;

  IF NOT FOUND
     OR v_asset.status IN ('deleted', 'failed')
     OR v_asset.purged_at IS NOT NULL
     OR (
       v_asset.content_hash IS NOT NULL
       AND EXISTS (
         SELECT 1
           FROM public.media_storage_generations AS g
          WHERE g.tenant_id = v_asset.tenant_id
            AND g.content_hash = v_asset.content_hash
            AND g.generation = COALESCE(v_asset.generation, '')
            AND g.state IN ('claimed', 'purged')
       )
     ) THEN
    RAISE EXCEPTION 'media_use_refused_asset_not_usable'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.media_uses_reject_deleted_or_claimed() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.media_uses_reject_deleted_or_claimed() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER media_uses_reject_deleted_or_claimed_trg
  BEFORE INSERT ON public.media_uses
  FOR EACH ROW
  EXECUTE FUNCTION private.media_uses_reject_deleted_or_claimed();

CREATE OR REPLACE FUNCTION public.prepare_media_upload_token(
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
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row public.media_assets%ROWTYPE;
BEGIN
  IF p_tenant_id IS NULL OR p_asset_id IS NULL THEN
    RAISE EXCEPTION 'prepare_media_upload_token: tenant and asset are required'
      USING ERRCODE = '22004';
  END IF;

  SELECT *
    INTO v_row
    FROM public.media_assets AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.id = p_asset_id
     FOR UPDATE;

  IF NOT FOUND OR v_row.status <> 'uploading' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'missing');
  END IF;

  UPDATE public.media_assets AS a
     SET upload_token_expires_at = GREATEST(
           COALESCE(a.upload_token_expires_at, '-infinity'::timestamptz),
           v_now + INTERVAL '3 hours'
         ),
         updated_at = v_now
   WHERE a.tenant_id = p_tenant_id
     AND a.id = p_asset_id
     AND a.status = 'uploading'
  RETURNING * INTO v_row;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'prepared',
    'upload_token_expires_at', v_row.upload_token_expires_at
  );
END;
$$;

ALTER FUNCTION public.prepare_media_upload_token(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.prepare_media_upload_token(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.prepare_media_upload_token(UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.resolve_media_finalize_generation(
  p_tenant_id UUID,
  p_asset_id UUID,
  p_content_hash TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.media_assets%ROWTYPE;
  v_gen public.media_storage_generations%ROWTYPE;
BEGIN
  IF p_tenant_id IS NULL OR p_asset_id IS NULL OR p_content_hash IS NULL THEN
    RAISE EXCEPTION 'resolve_media_finalize_generation: tenant, asset and content_hash are required'
      USING ERRCODE = '22004';
  END IF;

  SELECT *
    INTO v_row
    FROM public.media_assets AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.id = p_asset_id
     FOR SHARE;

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

  IF v_row.content_hash = p_content_hash
     AND COALESCE(v_row.generation, '') <> '' THEN
    SELECT g.*
      INTO v_gen
      FROM public.media_storage_generations AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.content_hash = p_content_hash
       AND g.generation = v_row.generation
       AND g.state = 'active'
     LIMIT 1;

    IF FOUND THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'resume_generation',
        'generation', v_gen.generation,
        'master_key', v_gen.master_key,
        'variants', v_gen.variants
      );
    END IF;
  END IF;

  SELECT g.*
    INTO v_gen
    FROM public.media_storage_generations AS g
   WHERE g.tenant_id = p_tenant_id
     AND g.content_hash = p_content_hash
     AND g.generation <> ''
     AND g.state = 'active'
     AND EXISTS (
       SELECT 1
         FROM public.media_assets AS h
        WHERE h.tenant_id = g.tenant_id
          AND h.content_hash = g.content_hash
          AND h.generation = g.generation
          AND h.status IN ('ready', 'contained')
     )
   ORDER BY g.created_at DESC
   LIMIT 1;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'reuse_candidate',
      'generation', v_gen.generation,
      'master_key', v_gen.master_key,
      'variants', v_gen.variants
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'new_generation',
    'generation', pg_catalog.gen_random_uuid()::text
  );
END;
$$;

ALTER FUNCTION public.resolve_media_finalize_generation(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.resolve_media_finalize_generation(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.resolve_media_finalize_generation(UUID, UUID, TEXT) TO service_role;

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
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_probe public.media_assets%ROWTYPE;
  v_row public.media_assets%ROWTYPE;
  v_gen public.media_storage_generations%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_prefix TEXT;
  v_suffix TEXT;
  v_generation TEXT;
  v_variants JSONB := COALESCE(p_variants, '{}'::jsonb);
  v_vname TEXT;
  v_vobj JSONB;
  v_vkey TEXT;
  v_inserted_gen_id UUID;
BEGIN
  IF p_tenant_id IS NULL OR p_asset_id IS NULL OR p_content_hash IS NULL OR p_master_key IS NULL THEN
    RAISE EXCEPTION 'media_finalize: tenant, asset, content_hash and master_key are required'
      USING ERRCODE = '22004';
  END IF;

  SELECT *
    INTO v_probe
    FROM public.media_assets AS a
   WHERE a.id = p_asset_id
     AND a.tenant_id = p_tenant_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'missing');
  END IF;

  IF v_probe.status = 'ready' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'ready',
      'row', pg_catalog.to_jsonb(v_probe)
    );
  END IF;

  IF v_probe.status <> 'uploading' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'terminal',
      'status', v_probe.status
    );
  END IF;

  v_prefix := p_tenant_id::text || '/' || p_content_hash;
  IF p_master_key = v_prefix THEN
    v_generation := '';
  ELSIF pg_catalog.left(p_master_key, pg_catalog.length(v_prefix) + 1) = v_prefix || '/' THEN
    v_suffix := pg_catalog.substr(p_master_key, pg_catalog.length(v_prefix) + 2);
    IF v_suffix !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'media_finalize: invalid generation key'
        USING ERRCODE = '22023';
    END IF;
    v_generation := v_suffix;
  ELSE
    RAISE EXCEPTION 'media_finalize: master_key does not match tenant and content_hash'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(v_variants) <> 'object' THEN
    RAISE EXCEPTION 'media_finalize: variants must be a json object'
      USING ERRCODE = '22023';
  END IF;

  FOR v_vname, v_vobj IN
    SELECT kv.key, kv.value
      FROM pg_catalog.jsonb_each(v_variants) AS kv
  LOOP
    IF v_vname NOT IN ('w320', 'w960', 'w1600')
       OR pg_catalog.jsonb_typeof(v_vobj) <> 'object' THEN
      RAISE EXCEPTION 'media_finalize: variant entry is invalid'
        USING ERRCODE = '22023';
    END IF;
    v_vkey := v_vobj->>'key';
    IF v_vkey IS NULL OR v_vkey <> p_master_key || '-' || v_vname THEN
      RAISE EXCEPTION 'media_finalize: variant key does not match tenant, content_hash and generation'
        USING ERRCODE = '22023';
    END IF;
  END LOOP;

  INSERT INTO public.media_storage_generations (
    tenant_id,
    content_hash,
    generation,
    master_key,
    variants,
    state
  ) VALUES (
    p_tenant_id,
    p_content_hash,
    v_generation,
    p_master_key,
    v_variants,
    'active'
  )
  ON CONFLICT (tenant_id, content_hash, generation) DO NOTHING
  RETURNING id INTO v_inserted_gen_id;

  SELECT *
    INTO v_gen
    FROM public.media_storage_generations AS g
   WHERE g.tenant_id = p_tenant_id
     AND g.content_hash = p_content_hash
     AND g.generation = v_generation
     FOR UPDATE;

  SELECT *
    INTO v_row
    FROM public.media_assets AS a
   WHERE a.id = p_asset_id
     AND a.tenant_id = p_tenant_id
     FOR UPDATE;

  IF NOT FOUND THEN
    IF v_inserted_gen_id IS NOT NULL THEN
      DELETE FROM public.media_storage_generations WHERE id = v_inserted_gen_id;
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'missing');
  END IF;

  IF v_row.status = 'ready' THEN
    IF v_inserted_gen_id IS NOT NULL THEN
      DELETE FROM public.media_storage_generations WHERE id = v_inserted_gen_id;
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'ready',
      'row', pg_catalog.to_jsonb(v_row)
    );
  END IF;

  IF v_row.status <> 'uploading' THEN
    IF v_inserted_gen_id IS NOT NULL THEN
      DELETE FROM public.media_storage_generations WHERE id = v_inserted_gen_id;
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'terminal',
      'status', v_row.status
    );
  END IF;

  IF v_gen.state <> 'active' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'generation_claimed',
      'generation', v_generation
    );
  END IF;

  -- A holder that joins a released generation restarts its fence.
  IF v_gen.claimed_at IS NOT NULL THEN
    UPDATE public.media_storage_generations AS g
       SET claimed_at = NULL
     WHERE g.id = v_gen.id;
  END IF;

  UPDATE public.media_assets AS a
     SET mime_type = p_mime_type,
         content_hash = p_content_hash,
         generation = NULLIF(v_generation, ''),
         master_key = p_master_key,
         variants = v_variants,
         byte_size = p_byte_size,
         width = p_width,
         height = p_height,
         updated_at = v_now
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
  'Platform-lane helper (AL-2679): postgres-owned SECURITY DEFINER so it can lock and write zero-grant public.media_storage_generations without granting table writes to service_role; validates master_key and variant prefixes and durably declares generation custody before Storage writes. EXECUTE for service_role only.';

ALTER FUNCTION public.declare_media_finalize(UUID, UUID, TEXT, TEXT, JSONB, TEXT, BIGINT, INTEGER, INTEGER, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.declare_media_finalize(UUID, UUID, TEXT, TEXT, JSONB, TEXT, BIGINT, INTEGER, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.declare_media_finalize(UUID, UUID, TEXT, TEXT, JSONB, TEXT, BIGINT, INTEGER, INTEGER, TIMESTAMPTZ) TO service_role;

DROP FUNCTION IF EXISTS public.publish_media_finalize(UUID, UUID, TEXT, TIMESTAMPTZ);

CREATE OR REPLACE FUNCTION public.publish_media_finalize(
  p_tenant_id UUID,
  p_asset_id UUID,
  p_content_hash TEXT,
  p_now TIMESTAMPTZ DEFAULT pg_catalog.now(),
  p_expected_master_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_expected_master_key TEXT := COALESCE(p_expected_master_key, p_tenant_id::text || '/' || p_content_hash);
  v_probe public.media_assets%ROWTYPE;
  v_row public.media_assets%ROWTYPE;
  v_gen public.media_storage_generations%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF p_tenant_id IS NULL OR p_asset_id IS NULL OR p_content_hash IS NULL THEN
    RAISE EXCEPTION 'media_finalize: tenant, asset and content_hash are required'
      USING ERRCODE = '22004';
  END IF;

  SELECT *
    INTO v_probe
    FROM public.media_assets AS a
   WHERE a.id = p_asset_id
     AND a.tenant_id = p_tenant_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'missing');
  END IF;

  IF v_probe.content_hash IS NOT NULL THEN
    SELECT *
      INTO v_gen
      FROM public.media_storage_generations AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.content_hash = v_probe.content_hash
       AND g.generation = COALESCE(v_probe.generation, '')
       FOR UPDATE;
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

  IF v_row.status NOT IN ('uploading', 'ready') THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'terminal',
      'status', v_row.status
    );
  END IF;

  IF v_row.content_hash IS DISTINCT FROM p_content_hash
     OR v_row.master_key IS DISTINCT FROM v_expected_master_key THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'mismatch',
      'status', v_row.status
    );
  END IF;

  IF v_row.status = 'ready' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'ready',
      'row', pg_catalog.to_jsonb(v_row)
    );
  END IF;

  IF v_gen.id IS NULL
     OR v_gen.content_hash IS DISTINCT FROM v_row.content_hash
     OR v_gen.generation IS DISTINCT FROM COALESCE(v_row.generation, '') THEN
    SELECT *
      INTO v_gen
      FROM public.media_storage_generations AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.content_hash = v_row.content_hash
       AND g.generation = COALESCE(v_row.generation, '')
       FOR UPDATE;
  END IF;

  IF v_gen.id IS NOT NULL AND v_gen.state <> 'active' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'generation_claimed',
      'generation', v_gen.generation
    );
  END IF;

  UPDATE public.media_assets AS a
     SET status = 'ready',
         updated_at = v_now
   WHERE a.id = p_asset_id
     AND a.tenant_id = p_tenant_id
     AND a.status = 'uploading'
     AND a.content_hash = p_content_hash
     AND a.master_key = v_expected_master_key
  RETURNING * INTO v_row;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'published',
    'row', pg_catalog.to_jsonb(v_row)
  );
END;
$$;

COMMENT ON FUNCTION public.publish_media_finalize(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT) IS
  'Platform-lane helper (AL-2679): postgres-owned SECURITY DEFINER so it can lock zero-grant public.media_storage_generations without granting table writes to service_role; atomically transitions a declared uploading row to ready under FOR UPDATE locks and returns an idempotent ready result only for the verified content hash and master key. Four-argument callers verify the legacy <tenant>/<hash> key. A different declaration returns mismatch. EXECUTE for service_role only.';

ALTER FUNCTION public.publish_media_finalize(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.publish_media_finalize(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.publish_media_finalize(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.open_media_purge_run(
  p_ttl_seconds INTEGER DEFAULT 900
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ttl INTEGER := GREATEST(60, LEAST(COALESCE(p_ttl_seconds, 900), 3600));
  v_run public.media_purge_runs%ROWTYPE;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(26790101);

  UPDATE public.media_purge_runs AS r
     SET status = 'failed',
         finished_at = COALESCE(r.finished_at, v_now),
         failure_code = COALESCE(r.failure_code, 'superseded_while_running')
   WHERE r.status = 'running';

  INSERT INTO public.media_purge_runs (
    started_at,
    expires_at,
    status
  ) VALUES (
    v_now,
    v_now + pg_catalog.make_interval(secs => v_ttl),
    'running'
  )
  RETURNING * INTO v_run;

  RETURN pg_catalog.jsonb_build_object(
    'run_id', v_run.id,
    'fencing_token', v_run.fencing_token,
    'expires_at', v_run.expires_at
  );
END;
$$;

ALTER FUNCTION public.open_media_purge_run(INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.open_media_purge_run(INTEGER) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.open_media_purge_run(INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.fail_abandoned_media_uploads(
  p_fencing_token UUID,
  p_limit INTEGER DEFAULT 100
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_run public.media_purge_runs%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_limit, 100), 500));
  v_abandoned INTEGER := 0;
BEGIN
  v_run := private.require_active_media_purge_run(p_fencing_token);

  WITH candidates AS (
    SELECT a.id
      FROM public.media_assets AS a
     WHERE a.status = 'uploading'
       AND v_now > GREATEST(
             a.created_at + INTERVAL '24 hours',
             COALESCE(a.upload_token_expires_at, '-infinity'::timestamptz)
           )
     ORDER BY a.created_at ASC, a.id ASC
     LIMIT v_limit
     FOR UPDATE SKIP LOCKED
  ),
  updated AS (
    UPDATE public.media_assets AS a
       SET status = 'failed',
           failed_at = COALESCE(a.failed_at, v_now),
           updated_at = v_now
      FROM candidates AS c
     WHERE a.id = c.id
       AND a.status = 'uploading'
       AND v_now > GREATEST(
             a.created_at + INTERVAL '24 hours',
             COALESCE(a.upload_token_expires_at, '-infinity'::timestamptz)
           )
    RETURNING a.id
  )
  SELECT pg_catalog.count(*)::integer INTO v_abandoned FROM updated;

  RETURN pg_catalog.jsonb_build_object('abandoned_count', v_abandoned);
END;
$$;

ALTER FUNCTION public.fail_abandoned_media_uploads(UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fail_abandoned_media_uploads(UUID, INTEGER) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.fail_abandoned_media_uploads(UUID, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_media_generation_purges(
  p_fencing_token UUID,
  p_limit INTEGER DEFAULT 50,
  p_disposable_tenant_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_run public.media_purge_runs%ROWTYPE;
  v_env_kind TEXT;
  v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_limit, 50), 200));
  v_failed_share INTEGER := v_limit / 5;
  v_scanned INTEGER := 0;
  v_skipped_live INTEGER := 0;
  v_skipped_shared INTEGER := 0;
  v_claimed_count INTEGER := 0;
  v_claims JSONB := '[]'::jsonb;
  v_cand RECORD;
  v_gen public.media_storage_generations%ROWTYPE;
  v_holder public.media_assets%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_has_live BOOLEAN;
  v_has_blocking_holder BOOLEAN;
  v_holder_count INTEGER;
  v_deleted_count INTEGER;
  v_failed_count INTEGER;
  v_keys TEXT[];
  v_vkey TEXT;
  v_claim_id UUID;
BEGIN
  v_run := private.require_active_media_purge_run(p_fencing_token);

  IF p_disposable_tenant_id IS NOT NULL THEN
    IF NOT private.is_disposable_environment() THEN
      RAISE EXCEPTION 'media_purge_disposable_scope_refused'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- A fifth of each batch goes first to the generations whose last failure is
  -- oldest, so never-tried generations cannot keep a failed one waiting.
  FOR v_cand IN
    SELECT c.id, c.created_at
      FROM (
    SELECT g.id, g.created_at, g.last_failed_at,
           pg_catalog.row_number() OVER (
             PARTITION BY g.last_failed_at IS NULL
             ORDER BY g.last_failed_at ASC, g.created_at ASC, g.id ASC
           ) AS group_rank
      FROM public.media_storage_generations AS g
     WHERE g.state IN ('active', 'claimed')
       AND (p_disposable_tenant_id IS NULL OR g.tenant_id = p_disposable_tenant_id)
       AND (
         EXISTS (
           SELECT 1
             FROM public.media_assets AS a
            WHERE a.tenant_id = g.tenant_id
              AND a.content_hash = g.content_hash
              AND COALESCE(a.generation, '') = g.generation
              AND a.purged_at IS NULL
              AND (
                (
                  a.status = 'deleted'
                  AND a.deleted_at IS NOT NULL
                  AND a.purge_after IS NOT NULL
                  AND a.purge_after <= v_now
                )
                OR (
                  a.status = 'failed'
                  AND a.master_key IS NOT NULL
                  AND v_now > GREATEST(
                    COALESCE(a.upload_token_expires_at, '-infinity'::timestamptz),
                    COALESCE(a.failed_at, a.created_at) + INTERVAL '1 hour'
                  )
                )
              )
         )
         OR (
           COALESCE(g.claimed_at, g.created_at) + INTERVAL '1 hour' < v_now
           AND NOT EXISTS (
             SELECT 1
               FROM public.media_assets AS a
              WHERE a.tenant_id = g.tenant_id
                AND a.content_hash = g.content_hash
                AND COALESCE(a.generation, '') = g.generation
           )
         )
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public.media_assets AS b
          WHERE b.tenant_id = g.tenant_id
            AND b.content_hash = g.content_hash
            AND COALESCE(b.generation, '') = g.generation
            AND (
              b.status IN ('ready', 'contained', 'uploading')
              OR (
                b.status = 'deleted'
                AND (
                  b.deleted_at IS NULL
                  OR b.purge_after IS NULL
                  OR b.purge_after > v_now
                )
              )
              OR (
                b.status = 'failed'
                AND v_now <= GREATEST(
                  COALESCE(b.upload_token_expires_at, '-infinity'::timestamptz),
                  COALESCE(b.failed_at, b.created_at) + INTERVAL '1 hour'
                )
              )
              OR private.media_asset_has_live_or_unknown_use(b.tenant_id, b.id)
            )
       )
           ) AS c
     ORDER BY (c.last_failed_at IS NOT NULL AND c.group_rank <= v_failed_share) DESC,
              c.last_failed_at ASC NULLS FIRST, c.created_at ASC, c.id ASC
  LOOP
    EXIT WHEN v_claimed_count >= v_limit;

    SELECT *
      INTO v_gen
      FROM public.media_storage_generations AS g
     WHERE g.id = v_cand.id
       FOR UPDATE;

    IF NOT FOUND OR v_gen.state = 'purged' THEN
      CONTINUE;
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.media_purge_claims AS c
       WHERE c.run_id = v_run.id
         AND c.claim_kind = 'generation'
         AND c.generation_id = v_gen.id
         AND c.status = 'claimed'
    ) THEN
      CONTINUE;
    END IF;

    v_scanned := v_scanned + 1;
    v_now := pg_catalog.clock_timestamp();
    v_has_live := FALSE;
    v_has_blocking_holder := FALSE;
    v_holder_count := 0;
    v_deleted_count := 0;
    v_failed_count := 0;
    v_keys := ARRAY[v_gen.master_key];

    FOR v_vkey IN
      SELECT kv.value->>'key'
        FROM pg_catalog.jsonb_each(COALESCE(v_gen.variants, '{}'::jsonb)) AS kv
       WHERE kv.value->>'key' IS NOT NULL
    LOOP
      IF NOT (v_vkey = ANY(v_keys)) THEN
        v_keys := pg_catalog.array_append(v_keys, v_vkey);
      END IF;
    END LOOP;

    FOR v_holder IN
      SELECT *
        FROM public.media_assets AS a
       WHERE a.tenant_id = v_gen.tenant_id
         AND a.content_hash = v_gen.content_hash
         AND COALESCE(a.generation, '') = v_gen.generation
       ORDER BY a.id ASC
       FOR UPDATE
    LOOP
      v_holder_count := v_holder_count + 1;

      IF private.media_asset_has_live_or_unknown_use(v_holder.tenant_id, v_holder.id) THEN
        v_has_live := TRUE;
      END IF;

      IF v_holder.status IN ('ready', 'contained', 'uploading') THEN
        v_has_blocking_holder := TRUE;
      ELSIF v_holder.status = 'deleted' THEN
        IF v_holder.deleted_at IS NULL
           OR v_holder.purge_after IS NULL
           OR v_holder.purge_after > v_now THEN
          v_has_blocking_holder := TRUE;
        ELSE
          v_deleted_count := v_deleted_count + 1;
        END IF;
      ELSIF v_holder.status = 'failed' THEN
        IF v_now <= GREATEST(
             COALESCE(v_holder.upload_token_expires_at, '-infinity'::timestamptz),
             COALESCE(v_holder.failed_at, v_holder.created_at) + INTERVAL '1 hour'
           ) THEN
          v_has_blocking_holder := TRUE;
        ELSE
          v_failed_count := v_failed_count + 1;
        END IF;
      END IF;

      IF v_holder.master_key IS NOT NULL AND NOT (v_holder.master_key = ANY(v_keys)) THEN
        v_keys := pg_catalog.array_append(v_keys, v_holder.master_key);
      END IF;

      FOR v_vkey IN
        SELECT kv.value->>'key'
          FROM pg_catalog.jsonb_each(COALESCE(v_holder.variants, '{}'::jsonb)) AS kv
         WHERE kv.value->>'key' IS NOT NULL
      LOOP
        IF NOT (v_vkey = ANY(v_keys)) THEN
          v_keys := pg_catalog.array_append(v_keys, v_vkey);
        END IF;
      END LOOP;
    END LOOP;

    IF v_has_live THEN
      v_skipped_live := v_skipped_live + 1;
      CONTINUE;
    END IF;

    IF v_holder_count = 0 THEN
      IF COALESCE(v_gen.claimed_at, v_gen.created_at) + INTERVAL '1 hour' >= v_now THEN
        v_skipped_shared := v_skipped_shared + 1;
        CONTINUE;
      END IF;
    ELSIF v_has_blocking_holder OR (v_deleted_count = 0 AND v_failed_count = 0) THEN
      v_skipped_shared := v_skipped_shared + 1;
      CONTINUE;
    END IF;

    UPDATE public.media_storage_generations AS g
       SET state = 'claimed',
           claimed_by_run_id = v_run.id,
           claimed_at = COALESCE(g.claimed_at, pg_catalog.clock_timestamp())
     WHERE g.id = v_gen.id;

    INSERT INTO public.media_purge_claims (
      run_id,
      claim_kind,
      tenant_id,
      generation_id,
      storage_keys,
      status,
      claimed_at
    ) VALUES (
      v_run.id,
      'generation',
      v_gen.tenant_id,
      v_gen.id,
      pg_catalog.to_jsonb(v_keys),
      'claimed',
      v_now
    )
    RETURNING id INTO v_claim_id;

    v_claimed_count := v_claimed_count + 1;

    v_claims := v_claims || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'claim_id', v_claim_id,
        'tenant_id', v_gen.tenant_id,
        'content_hash', v_gen.content_hash,
        'storage_keys', pg_catalog.to_jsonb(v_keys),
        'deleted_count', v_deleted_count,
        'declared_failed_count', v_failed_count
      )
    );
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'scanned', v_scanned,
    'skipped_live_use', v_skipped_live,
    'skipped_shared', v_skipped_shared,
    'claims', v_claims
  );
END;
$$;

ALTER FUNCTION public.claim_media_generation_purges(UUID, INTEGER, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_media_generation_purges(UUID, INTEGER, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.claim_media_generation_purges(UUID, INTEGER, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_media_staging_sweeps(
  p_fencing_token UUID,
  p_limit INTEGER DEFAULT 50,
  p_disposable_tenant_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_run public.media_purge_runs%ROWTYPE;
  v_env_kind TEXT;
  v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_limit, 50), 200));
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_claims JSONB := '[]'::jsonb;
  v_asset public.media_assets%ROWTYPE;
  v_claim_id UUID;
  v_key TEXT;
BEGIN
  v_run := private.require_active_media_purge_run(p_fencing_token);

  IF p_disposable_tenant_id IS NOT NULL THEN
    IF NOT private.is_disposable_environment() THEN
      RAISE EXCEPTION 'media_purge_disposable_scope_refused'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  FOR v_asset IN
    SELECT *
      FROM public.media_assets AS a
     WHERE a.status IN ('ready', 'contained', 'failed', 'deleted')
       AND a.staging_swept_at IS NULL
       AND (p_disposable_tenant_id IS NULL OR a.tenant_id = p_disposable_tenant_id)
       AND (
         (a.upload_token_expires_at IS NOT NULL AND v_now > a.upload_token_expires_at)
         OR (a.upload_token_expires_at IS NULL AND v_now > a.created_at + INTERVAL '3 hours')
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public.media_purge_claims AS c
          WHERE c.run_id = v_run.id
            AND c.claim_kind = 'staging'
            AND c.asset_id = a.id
            AND c.status = 'claimed'
       )
     ORDER BY a.created_at ASC, a.id ASC
     LIMIT v_limit
     FOR UPDATE SKIP LOCKED
  LOOP
    v_key := 'tmp/' || v_asset.tenant_id::text || '/' || v_asset.id::text;
    INSERT INTO public.media_purge_claims (
      run_id,
      claim_kind,
      tenant_id,
      asset_id,
      storage_keys,
      status,
      claimed_at
    ) VALUES (
      v_run.id,
      'staging',
      v_asset.tenant_id,
      v_asset.id,
      pg_catalog.jsonb_build_array(v_key),
      'claimed',
      v_now
    )
    RETURNING id INTO v_claim_id;

    v_claims := v_claims || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'claim_id', v_claim_id,
        'tenant_id', v_asset.tenant_id,
        'asset_id', v_asset.id,
        'storage_keys', pg_catalog.jsonb_build_array(v_key)
      )
    );
  END LOOP;

  RETURN pg_catalog.jsonb_build_object('claims', v_claims);
END;
$$;

ALTER FUNCTION public.claim_media_staging_sweeps(UUID, INTEGER, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_media_staging_sweeps(UUID, INTEGER, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.claim_media_staging_sweeps(UUID, INTEGER, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_media_purge_claim(
  p_fencing_token UUID,
  p_claim_id UUID,
  p_outcome TEXT,
  p_failure_code TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_run public.media_purge_runs%ROWTYPE;
  v_claim public.media_purge_claims%ROWTYPE;
  v_gen public.media_storage_generations%ROWTYPE;
  v_asset public.media_assets%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_code TEXT;
  v_has_holder BOOLEAN := FALSE;
BEGIN
  v_run := private.require_active_media_purge_run(p_fencing_token);

  IF p_claim_id IS NULL OR p_outcome NOT IN ('purged', 'swept', 'failed') THEN
    RAISE EXCEPTION 'complete_media_purge_claim: invalid arguments'
      USING ERRCODE = '22023';
  END IF;

  IF p_outcome = 'failed' THEN
    v_code := COALESCE(NULLIF(p_failure_code, ''), 'storage_purge_failed');
    IF v_code !~ '^[a-z0-9_]{1,64}$' THEN
      v_code := 'storage_purge_failed';
    END IF;
  ELSE
    v_code := NULL;
  END IF;

  SELECT *
    INTO v_claim
    FROM public.media_purge_claims AS c
   WHERE c.id = p_claim_id
     AND c.run_id = v_run.id
     FOR UPDATE;

  IF NOT FOUND OR v_claim.status <> 'claimed' THEN
    RAISE EXCEPTION 'media_purge_claim_invalid'
      USING ERRCODE = '40001';
  END IF;

  IF v_claim.claim_kind = 'generation' THEN
    SELECT *
      INTO v_gen
      FROM public.media_storage_generations AS g
     WHERE g.id = v_claim.generation_id
       FOR UPDATE;

    IF p_outcome = 'purged' THEN
      FOR v_asset IN
        SELECT *
          FROM public.media_assets AS a
         WHERE a.tenant_id = v_gen.tenant_id
           AND a.content_hash = v_gen.content_hash
           AND COALESCE(a.generation, '') = v_gen.generation
         ORDER BY a.id ASC
         FOR UPDATE
      LOOP
        v_has_holder := TRUE;
        IF private.media_asset_has_live_or_unknown_use(v_asset.tenant_id, v_asset.id)
           OR (
             v_asset.status = 'deleted'
             AND (v_asset.deleted_at IS NULL OR v_asset.purge_after IS NULL OR v_asset.purge_after > v_now)
           )
           OR (
             v_asset.status = 'failed'
             AND v_now <= GREATEST(
               COALESCE(v_asset.upload_token_expires_at, '-infinity'::timestamptz),
               COALESCE(v_asset.failed_at, v_asset.created_at) + INTERVAL '1 hour'
             )
           )
           OR v_asset.status NOT IN ('deleted', 'failed') THEN
          RAISE EXCEPTION 'media_purge_completion_precondition_failed'
            USING ERRCODE = '23514';
        END IF;
      END LOOP;

      -- An upload already in flight can land after the first holderless pass
      -- checked Storage for the last key. That pass keeps claimed_at as the
      -- fence and releases the claim; only a pass an hour after it purges.
      IF v_has_holder OR v_claim.claimed_at >= v_gen.claimed_at + INTERVAL '1 hour' THEN
        UPDATE public.media_storage_generations AS g
           SET state = 'purged',
               purged_at = v_now,
               last_failure_code = NULL,
               last_failed_at = NULL
         WHERE g.id = v_gen.id;
      ELSE
        UPDATE public.media_storage_generations AS g
           SET state = 'active',
               claimed_by_run_id = NULL,
               last_failure_code = NULL,
               last_failed_at = NULL
         WHERE g.id = v_gen.id;
      END IF;

      UPDATE public.media_assets AS a
         SET purged_at = v_now,
             purge_failure_code = NULL,
             purge_failed_at = NULL,
             updated_at = v_now
       WHERE a.tenant_id = v_gen.tenant_id
         AND a.content_hash = v_gen.content_hash
         AND COALESCE(a.generation, '') = v_gen.generation
         AND a.status IN ('deleted', 'failed');

      UPDATE public.media_purge_claims AS c
         SET status = 'completed',
             failure_code = NULL,
             completed_at = v_now
       WHERE c.id = v_claim.id;
    ELSE
      UPDATE public.media_storage_generations AS g
         SET last_failure_code = v_code,
             last_failed_at = v_now
       WHERE g.id = v_gen.id;

      UPDATE public.media_assets AS a
         SET purge_failure_code = v_code,
             purge_failed_at = v_now,
             updated_at = v_now
       WHERE a.tenant_id = v_gen.tenant_id
         AND a.content_hash = v_gen.content_hash
         AND COALESCE(a.generation, '') = v_gen.generation;

      UPDATE public.media_purge_claims AS c
         SET status = 'failed',
             failure_code = v_code,
             completed_at = v_now
       WHERE c.id = v_claim.id;
    END IF;
  ELSE
    SELECT *
      INTO v_asset
      FROM public.media_assets AS a
     WHERE a.id = v_claim.asset_id
       FOR UPDATE;

    IF p_outcome = 'swept' THEN
      IF v_asset.status NOT IN ('ready', 'contained', 'failed', 'deleted')
         OR (v_asset.upload_token_expires_at IS NOT NULL AND v_now <= v_asset.upload_token_expires_at) THEN
        RAISE EXCEPTION 'media_staging_sweep_precondition_failed'
          USING ERRCODE = '23514';
      END IF;

      UPDATE public.media_assets AS a
         SET staging_swept_at = v_now,
             purge_failure_code = NULL,
             purge_failed_at = NULL,
             updated_at = v_now
       WHERE a.id = v_asset.id;

      UPDATE public.media_purge_claims AS c
         SET status = 'completed',
             failure_code = NULL,
             completed_at = v_now
       WHERE c.id = v_claim.id;
    ELSE
      UPDATE public.media_assets AS a
         SET purge_failure_code = v_code,
             purge_failed_at = v_now,
             updated_at = v_now
       WHERE a.id = v_asset.id;

      UPDATE public.media_purge_claims AS c
         SET status = 'failed',
             failure_code = v_code,
             completed_at = v_now
       WHERE c.id = v_claim.id;
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object('ok', TRUE);
END;
$$;

ALTER FUNCTION public.complete_media_purge_claim(UUID, UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.complete_media_purge_claim(UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.complete_media_purge_claim(UUID, UUID, TEXT, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.finish_media_purge_run(
  p_fencing_token UUID,
  p_status TEXT,
  p_counts JSONB DEFAULT '{}'::jsonb,
  p_failure_code TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_run public.media_purge_runs%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_code TEXT;
BEGIN
  v_run := private.require_active_media_purge_run(p_fencing_token);

  IF p_status NOT IN ('completed', 'failed') THEN
    RAISE EXCEPTION 'finish_media_purge_run: invalid status'
      USING ERRCODE = '22023';
  END IF;

  IF p_status = 'failed' THEN
    v_code := COALESCE(NULLIF(p_failure_code, ''), 'media_purge_run_failed');
    IF v_code !~ '^[a-z0-9_]{1,64}$' THEN
      v_code := 'media_purge_run_failed';
    END IF;
  ELSE
    v_code := NULL;
  END IF;

  UPDATE public.media_purge_runs AS r
     SET status = p_status,
         finished_at = v_now,
         scanned_count = GREATEST(0, COALESCE((p_counts->>'scanned')::integer, 0)),
         purged_count = GREATEST(0, COALESCE((p_counts->>'purged')::integer, 0)),
         skipped_live_use_count = GREATEST(0, COALESCE((p_counts->>'skippedLiveUse')::integer, 0)),
         skipped_shared_count = GREATEST(0, COALESCE((p_counts->>'skippedShared')::integer, 0)),
         abandoned_failed_count = GREATEST(0, COALESCE((p_counts->>'abandonedFailed')::integer, 0)),
         declared_failed_purged_count = GREATEST(0, COALESCE((p_counts->>'declaredFailedPurged')::integer, 0)),
         staging_swept_count = GREATEST(0, COALESCE((p_counts->>'stagingSwept')::integer, 0)),
         failed_storage_calls = GREATEST(0, COALESCE((p_counts->>'failedStorageCalls')::integer, 0)),
         failure_code = v_code
   WHERE r.id = v_run.id
     AND r.status = 'running';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'media_purge_run_token_stale' USING ERRCODE = '40001';
  END IF;

  RETURN pg_catalog.jsonb_build_object('ok', TRUE);
END;
$$;

ALTER FUNCTION public.finish_media_purge_run(UUID, TEXT, JSONB, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.finish_media_purge_run(UUID, TEXT, JSONB, TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.finish_media_purge_run(UUID, TEXT, JSONB, TEXT) TO service_role;

DO $$
BEGIN
  IF pg_catalog.has_table_privilege('authenticated', 'public.media_assets', 'INSERT')
     OR pg_catalog.has_table_privilege('authenticated', 'public.media_assets', 'UPDATE')
     OR pg_catalog.has_table_privilege('authenticated', 'public.media_assets', 'DELETE')
     OR pg_catalog.has_column_privilege('service_role', 'public.media_assets', 'purged_at', 'UPDATE')
     OR pg_catalog.has_column_privilege('service_role', 'public.media_assets', 'staging_swept_at', 'UPDATE')
     OR pg_catalog.has_column_privilege('service_role', 'public.media_assets', 'upload_token_expires_at', 'UPDATE')
     OR pg_catalog.has_column_privilege('service_role', 'public.media_assets', 'failed_at', 'UPDATE')
     OR pg_catalog.has_column_privilege('service_role', 'public.media_assets', 'generation', 'UPDATE')
     OR pg_catalog.has_column_privilege('service_role', 'public.media_assets', 'purge_failure_code', 'UPDATE')
     OR pg_catalog.has_column_privilege('service_role', 'public.media_assets', 'purge_failed_at', 'UPDATE')
     OR pg_catalog.has_table_privilege('service_role', 'public.media_purge_runs', 'INSERT')
     OR pg_catalog.has_table_privilege('service_role', 'public.media_storage_generations', 'INSERT')
     OR pg_catalog.has_table_privilege('service_role', 'public.media_purge_claims', 'INSERT') THEN
    RAISE EXCEPTION 'AL-2679: media purge privileges violated zero-new-grant invariant';
  END IF;
END;
$$;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
