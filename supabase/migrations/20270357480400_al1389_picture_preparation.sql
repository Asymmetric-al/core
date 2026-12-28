-- AL-1389. Keep the upload clock and the proof of the winning preparation private.
-- Recovery. A second run stops at ADD CONSTRAINT picture_preparation_clock (42710) and changes nothing.
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.cms_media_preparation(uuid,uuid,uuid,uuid,text,bigint,jsonb)') IS NOT NULL
--   AND EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'guard_picture_preparation'
--               AND tgrelid = pg_catalog.to_regclass('public.media_assets'));
-- Check ends
-- Reconcile the ledger only after confirming this check. Rollback keeps the private proof.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE private.cms_media_intakes
  ADD COLUMN IF NOT EXISTS adopted_upload boolean NOT NULL DEFAULT false,
  ALTER COLUMN expected_source_sha256 DROP NOT NULL,
  ALTER COLUMN details DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS attempt_no bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS attempt_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS attempt_until timestamptz,
  ADD COLUMN IF NOT EXISTS preparation_problem text,
  ADD COLUMN IF NOT EXISTS service_failures integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS preparing_write boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS declared_manifest text,
  ADD COLUMN IF NOT EXISTS verified_source_sha256 text,
  ADD COLUMN IF NOT EXISTS processor_version text,
  ADD COLUMN IF NOT EXISTS profile_version text,
  ADD COLUMN IF NOT EXISTS manifest_sha256 text,
  ADD COLUMN IF NOT EXISTS verified_at timestamptz,
  ADD CONSTRAINT picture_preparation_clock CHECK (
    (attempt_no = 0 AND attempt_started_at IS NULL AND attempt_until IS NULL)
    OR (attempt_no > 0 AND attempt_started_at IS NOT NULL AND attempt_until IS NOT NULL
      AND pg_catalog.isfinite(attempt_started_at) AND pg_catalog.isfinite(attempt_until)
      AND attempt_started_at < attempt_until AND attempt_until <= resume_until)
  ) NOT VALID,
  ADD CONSTRAINT picture_preparation_proof CHECK (
    service_failures >= 0 AND (preparation_problem IS NULL OR preparation_problem IN
      ('service','waiting','animated','pixels','invalid','unsupported','size'))
    AND (declared_manifest IS NULL OR declared_manifest ~ '^[0-9a-f]{64}$')
    AND (pg_catalog.num_nonnulls(verified_source_sha256, processor_version, profile_version, manifest_sha256, verified_at) = 0
      OR (pg_catalog.num_nonnulls(verified_source_sha256, processor_version, profile_version, manifest_sha256, verified_at) = 5
        AND attempt_no > 0 AND expected_source_sha256 IS NOT NULL AND verified_source_sha256 = expected_source_sha256
        AND processor_version = 'sharp-v1' AND profile_version = 'web-v1'
        AND manifest_sha256 ~ '^[0-9a-f]{64}$' AND declared_manifest IS NOT NULL AND manifest_sha256 = declared_manifest
        AND verified_at >= attempt_started_at AND verified_at < attempt_until))
  ) NOT VALID;

-- A picture sent before receipts has no description or client digest. Only
-- the preparation command can adopt it. Keep the original requirements on
-- every new intake, including during a rollback.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'picture_intake_origin'
    AND conrelid = 'private.cms_media_intakes'::pg_catalog.regclass) THEN
    ALTER TABLE private.cms_media_intakes ADD CONSTRAINT picture_intake_origin CHECK (
      (NOT adopted_upload AND details IS NOT NULL AND expected_source_sha256 IS NOT NULL)
      OR (adopted_upload AND details IS NULL AND (expected_source_sha256 IS NOT NULL
        OR (source_checked_at IS NULL AND verified_at IS NULL)))
    ) NOT VALID;
  END IF;
END $$;

-- Older Storage commands still serve other uploads. A receipt permits their writes
-- only inside the locked command below. The ordinary 24-hour sweep stays available.
CREATE FUNCTION private.guard_picture_preparation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  receipt private.cms_media_intakes;
BEGIN
  IF TG_TABLE_NAME = 'cms_media_intakes' THEN
    IF OLD.attempt_no > 0 AND OLD.attempt_no = NEW.attempt_no AND NOT OLD.preparing_write THEN
      RAISE EXCEPTION 'Preparation required' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO receipt FROM private.cms_media_intakes
   WHERE tenant_id = OLD.tenant_id AND locale = 'en' AND asset_id = OLD.id;
  IF NOT FOUND OR receipt.preparing_write THEN RETURN NEW; END IF;
  IF NEW.status = 'failed' AND (receipt.attempt_no = 0 OR receipt.resume_until <= pg_catalog.clock_timestamp()) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Preparation required' USING ERRCODE = '42501';
END $$;
REVOKE ALL ON FUNCTION private.guard_picture_preparation() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER guard_picture_preparation BEFORE UPDATE OF
  content_hash, master_key, generation, variants, width, height, byte_size, mime_type, status ON public.media_assets
  FOR EACH ROW WHEN (OLD.status = 'uploading' AND NEW.status IN ('uploading','ready','failed'))
  EXECUTE FUNCTION private.guard_picture_preparation();
CREATE TRIGGER guard_picture_source BEFORE UPDATE OF source_checked_at ON private.cms_media_intakes
  FOR EACH ROW EXECUTE FUNCTION private.guard_picture_preparation();

CREATE FUNCTION private.picture_progress(p_status text, r private.cms_media_intakes)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT pg_catalog.jsonb_build_object(
    'since', r.attempt_started_at,
    'status', CASE
      WHEN p_status IN ('uploading','failed') AND r.failure_code IS NULL
        AND r.resume_until <= pg_catalog.clock_timestamp() THEN 'expired'
      WHEN p_status <> 'uploading' OR r.attempt_no = 0 OR r.preparation_problem = 'waiting' THEN p_status
      WHEN r.preparation_problem = 'service' THEN CASE WHEN r.service_failures >= 3 THEN 'support' ELSE 'retry' END
      WHEN r.attempt_until <= pg_catalog.clock_timestamp() THEN 'delayed'
      ELSE 'preparing' END,
    'reason', CASE WHEN p_status IN ('contained','ready') THEN NULL
      WHEN r.preparation_problem = 'waiting' THEN NULL
      WHEN r.failure_code = 'abandoned' THEN 'abandoned'
      ELSE coalesce(r.preparation_problem, r.failure_code) END);
$$;
REVOKE ALL ON FUNCTION private.picture_progress(text,private.cms_media_intakes) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.picture_progress(text,private.cms_media_intakes) TO tenant_guard;

-- Hash the master first, then all requested widths in increasing order. Derive
-- the required names from the oriented width, never from the supplied keys.
CREATE FUNCTION private.picture_manifest(p jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  width integer := (p->>'width')::integer;
  height integer := (p->>'height')::integer;
  variants jsonb := p->'variants';
  outputs jsonb;
  item jsonb;
  size integer;
  name text;
BEGIN
  IF (p->>'processor' = 'sharp-v1' AND p->>'profile' = 'web-v1'
      AND p->>'contentHash' ~ '^[0-9a-f]{64}$' AND p->>'source' ~ '^[0-9a-f]{64}$'
      AND width > 0 AND height > 0 AND width::bigint * height <= 25000000
      AND (p->>'byteSize')::bigint BETWEEN 1 AND 15728640
      AND p->>'mimeType' IN ('image/jpeg','image/png','image/webp')
      AND pg_catalog.jsonb_typeof(variants) = 'object') IS NOT TRUE THEN RETURN NULL; END IF;

  outputs := pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_array(
    'master', p->>'contentHash', (p->>'byteSize')::bigint, width, height, p->>'mimeType'));
  FOREACH size IN ARRAY ARRAY[320,960,1600] LOOP
    EXIT WHEN size > 320 AND size > width;
    name := 'w' || size;
    item := variants->name;
    IF (item->>'key' = (p->>'masterKey') || '-' || name AND item->>'sha256' ~ '^[0-9a-f]{64}$'
        AND item->>'mime_type' IN ('image/jpeg','image/png','image/webp')
        AND (item->>'width')::integer = least(width, size)
        AND (item->>'height')::integer BETWEEN 1 AND height
        AND (item->>'byte_size')::bigint BETWEEN 1 AND 4194304
        AND item = pg_catalog.jsonb_build_object('key',item->>'key','sha256',item->>'sha256',
          'mime_type',item->>'mime_type','width',(item->>'width')::integer,
          'height',(item->>'height')::integer,'byte_size',(item->>'byte_size')::bigint)) IS NOT TRUE THEN RETURN NULL; END IF;
    outputs := outputs || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_array(
      name, item->>'sha256', item->'byte_size', item->'width', item->'height', item->>'mime_type'));
    variants := variants - name;
  END LOOP;
  IF variants <> '{}'::jsonb THEN RETURN NULL; END IF;
  RETURN pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(outputs::text, 'UTF8')), 'hex');
END $$;
REVOKE ALL ON FUNCTION private.picture_manifest(jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.cms_media_preparation(
  p_tenant_id uuid, p_asset_id uuid, p_actor_id uuid, p_assignment_id uuid,
  p_action text, p_attempt bigint, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r private.cms_media_intakes;
  a public.media_assets;
  g public.media_storage_generations;
  state text;
  instant timestamptz;
  result jsonb;
  reason text;
  fingerprint text;
  hash text := p_payload->>'contentHash';
  master text := p_payload->>'masterKey';
  generation_key text := pg_catalog.split_part(master, '/', 3);
BEGIN
  -- Lock an existing generation before the asset, in the purge order.
  IF p_action IN ('declare','ready') THEN
    PERFORM 1 FROM public.tenants WHERE id = p_tenant_id FOR SHARE;
    PERFORM 1 FROM authz.memberships WHERE tenant_id = p_tenant_id AND id = p_assignment_id FOR SHARE;
    SELECT * INTO g FROM public.media_storage_generations
      WHERE tenant_id = p_tenant_id AND content_hash = hash AND generation = generation_key FOR UPDATE;
  END IF;
  state := public.check_cms_media_source(p_tenant_id,p_asset_id,p_actor_id,p_assignment_id,NULL,NULL,NULL);
  SELECT * INTO r FROM private.cms_media_intakes
    WHERE tenant_id = p_tenant_id AND locale = 'en' AND asset_id = p_asset_id FOR UPDATE;
  IF NOT FOUND AND p_action = 'begin' AND state = 'uploading' THEN
    INSERT INTO private.cms_media_intakes
      (tenant_id,actor_id,assignment_id,operation_id,asset_id,started_at,resume_until,adopted_upload)
    SELECT tenant_id,p_actor_id,p_assignment_id,pg_catalog.gen_random_uuid(),id,created_at,created_at + interval '24 hours',true
      FROM public.media_assets WHERE tenant_id = p_tenant_id AND id = p_asset_id
      RETURNING * INTO STRICT r;
  END IF;
  IF r.asset_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome','current','status',state,'since',NULL,'reason',NULL);
  END IF;
  SELECT * INTO STRICT a FROM public.media_assets WHERE tenant_id = p_tenant_id AND id = p_asset_id;
  instant := pg_catalog.clock_timestamp();
  result := '{"outcome":"current"}'::jsonb || private.picture_progress(a.status, r);
  IF state <> 'uploading' OR instant >= r.resume_until THEN RETURN result; END IF;

  IF p_action = 'begin' THEN
    IF result->>'status' IN ('preparing','support') THEN RETURN result; END IF;
    UPDATE private.cms_media_intakes SET
      attempt_no = attempt_no + 1, attempt_started_at = instant,
      attempt_until = least(instant + interval '120 seconds', resume_until),
      preparation_problem = NULL, source_checked_at = NULL, declared_manifest = NULL
      WHERE tenant_id = p_tenant_id AND locale = 'en' AND asset_id = p_asset_id RETURNING * INTO r;
    RETURN pg_catalog.jsonb_build_object('outcome','started','attempt',r.attempt_no,'since',instant);
  END IF;
  IF r.attempt_no IS DISTINCT FROM p_attempt OR r.attempt_no = 0 OR instant >= r.attempt_until
     OR r.preparation_problem IS NOT NULL THEN RETURN result; END IF;

  IF p_action IN ('declare','ready') THEN
    fingerprint := private.picture_manifest(p_payload);
    IF fingerprint IS NULL OR r.source_checked_at IS NULL
       OR r.expected_source_sha256 IS DISTINCT FROM p_payload->>'source'
       OR a.declared_mime_type IS DISTINCT FROM p_payload->>'mimeType'
       OR master IS DISTINCT FROM p_tenant_id::text || '/' || hash || '/' || generation_key
       OR generation_key = '' OR (r.declared_manifest IS NOT NULL AND r.declared_manifest <> fingerprint)
       OR (a.content_hash IS NOT NULL AND (a.content_hash IS DISTINCT FROM hash
          OR a.master_key IS DISTINCT FROM master OR a.generation IS DISTINCT FROM generation_key
          OR a.variants IS DISTINCT FROM p_payload->'variants' OR a.mime_type IS DISTINCT FROM p_payload->>'mimeType'
          OR a.byte_size IS DISTINCT FROM (p_payload->>'byteSize')::bigint
          OR a.width IS DISTINCT FROM (p_payload->>'width')::integer OR a.height IS DISTINCT FROM (p_payload->>'height')::integer))
       OR (g.id IS NOT NULL AND (g.master_key IS DISTINCT FROM master OR g.variants IS DISTINCT FROM p_payload->'variants'))
       OR (p_action = 'ready' AND (g.id IS NULL OR g.state <> 'active' OR a.content_hash IS NULL
          OR r.declared_manifest IS DISTINCT FROM fingerprint)) THEN
      RETURN '{"outcome":"mismatch"}';
    END IF;
  END IF;

  UPDATE private.cms_media_intakes SET preparing_write = true
    WHERE tenant_id = p_tenant_id AND locale = 'en' AND asset_id = p_asset_id;
  CASE p_action
  WHEN 'source' THEN
    IF r.declared_manifest IS NOT NULL OR p_payload->>'size' IS NULL THEN
      RAISE EXCEPTION 'Invalid source' USING ERRCODE = '22023';
    END IF;
    IF r.adopted_upload AND r.expected_source_sha256 IS NULL AND p_payload->>'sha256' ~ '^[0-9a-f]{64}$' THEN
      UPDATE private.cms_media_intakes SET expected_source_sha256 = p_payload->>'sha256'
        WHERE tenant_id = p_tenant_id AND locale = 'en' AND asset_id = p_asset_id;
    END IF;
    state := public.check_cms_media_source(p_tenant_id,p_asset_id,p_actor_id,p_assignment_id,
      (p_payload->>'size')::bigint,p_payload->>'type',p_payload->>'sha256');
    result := pg_catalog.jsonb_build_object('outcome', state);
    IF state = 'invalid' THEN
      UPDATE private.cms_media_intakes SET preparation_problem = 'unsupported'
        WHERE tenant_id = p_tenant_id AND locale = 'en' AND asset_id = p_asset_id;
    END IF;
  WHEN 'declare' THEN
    result := public.declare_media_finalize(p_tenant_id,p_asset_id,hash,master,p_payload->'variants',
      p_payload->>'mimeType',(p_payload->>'byteSize')::bigint,(p_payload->>'width')::integer,(p_payload->>'height')::integer,instant);
    IF result->>'outcome' = 'declared' THEN
      UPDATE private.cms_media_intakes SET declared_manifest = fingerprint
        WHERE tenant_id = p_tenant_id AND locale = 'en' AND asset_id = p_asset_id;
    END IF;
  WHEN 'ready' THEN
    result := public.publish_media_finalize(p_tenant_id,p_asset_id,hash,instant,master);
    IF result->>'outcome' = 'published' THEN
      UPDATE private.cms_media_intakes SET verified_source_sha256 = p_payload->>'source',
        processor_version = p_payload->>'processor', profile_version = p_payload->>'profile',
        manifest_sha256 = fingerprint, verified_at = instant
        WHERE tenant_id = p_tenant_id AND locale = 'en' AND asset_id = p_asset_id;
    END IF;
  WHEN 'fail' THEN
    reason := p_payload->>'reason';
    IF reason IS NULL OR reason NOT IN ('service','waiting','invalid','animated','pixels','size') THEN
      RAISE EXCEPTION 'Invalid reason' USING ERRCODE = '22023';
    END IF;
    IF reason NOT IN ('service','waiting') THEN
      UPDATE public.media_assets SET status = 'failed', updated_at = instant
        WHERE tenant_id = p_tenant_id AND id = p_asset_id RETURNING * INTO a;
    END IF;
    UPDATE private.cms_media_intakes SET preparation_problem = reason,
      failure_code = CASE WHEN a.status = 'failed' THEN 'invalid' END,
      service_failures = service_failures + CASE WHEN reason = 'service' THEN 1 ELSE 0 END
      WHERE tenant_id = p_tenant_id AND locale = 'en' AND asset_id = p_asset_id RETURNING * INTO r;
    result := '{"outcome":"recorded"}'::jsonb || private.picture_progress(a.status, r);
  ELSE
    RAISE EXCEPTION 'Invalid preparation' USING ERRCODE = '22023';
  END CASE;
  UPDATE private.cms_media_intakes SET preparing_write = false
    WHERE tenant_id = p_tenant_id AND locale = 'en' AND asset_id = p_asset_id;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.cms_media_preparation(uuid,uuid,uuid,uuid,text,bigint,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cms_media_preparation(uuid,uuid,uuid,uuid,text,bigint,jsonb) TO service_role;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.cms_media_uploads(p_tenant_id uuid, p_operation_id uuid, p_asset_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c tenant_guard.command_context;
BEGIN
  c := tenant_guard.begin_human_command(p_tenant_id, 'web_studio.edit');
  RETURN (SELECT coalesce(pg_catalog.jsonb_agg(entry), '[]'::jsonb) FROM (
    SELECT pg_catalog.jsonb_build_object(
      'operationId', i.operation_id, 'assetId', a.id, 'details', i.details,
      'startedAt', a.created_at, 'resumeUntil', i.resume_until,
      'byteSize', a.declared_byte_size, 'mimeType', a.declared_mime_type,
      'registered', i.registered_at IS NOT NULL
    ) || private.picture_progress(a.status, i) AS entry
    FROM public.media_assets AS a
    LEFT JOIN private.cms_media_intakes AS i
      ON i.tenant_id = a.tenant_id AND i.locale = 'en' AND i.asset_id = a.id
    WHERE a.tenant_id = c.tenant_id AND a.created_by = c.actor_id
      AND (p_operation_id IS NULL OR i.operation_id = p_operation_id)
      AND (p_asset_id IS NULL OR a.id = p_asset_id)
      AND ((i.actor_id = c.actor_id AND i.assignment_id = c.assignment_id)
           OR (i.asset_id IS NULL AND a.status = 'ready'))
      AND a.care_purpose IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.ministry_media_uploads x WHERE x.tenant_id = a.tenant_id AND x.asset_id = a.id)
      AND NOT EXISTS (SELECT 1 FROM public.donor_avatar_uploads x WHERE x.tenant_id = a.tenant_id AND x.asset_id = a.id)
      AND (p_operation_id IS NOT NULL OR p_asset_id IS NOT NULL OR
           (i.registered_at IS NULL AND (a.status = 'ready' OR a.created_at > pg_catalog.now() - interval '48 hours')))
    ORDER BY (i.asset_id IS NOT NULL AND i.registered_at IS NULL AND a.status IN ('uploading','ready')
              AND (a.status = 'ready' OR i.resume_until > pg_catalog.now())) DESC, a.created_at DESC, a.id
    LIMIT 100
  ) AS entries);
END $$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';
COMMIT;
