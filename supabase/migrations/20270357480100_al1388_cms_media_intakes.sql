-- EXPAND-EXCEPTION: Initial restrictions cover only this new private table, also retained with no grants by its rollback. issue=AL-1388
-- AL-1388. One contribution per uploader key, including its original editorial intent.
-- Recovery. A second run stops at CREATE POLICY (42710) and changes nothing.
-- Repair the ledger only if this read-only check is true, otherwise investigate.
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.start_cms_media_upload(uuid,uuid,bigint,text,text,jsonb)') IS NOT NULL
--    AND pg_catalog.to_regprocedure('public.confirm_cms_media_registration(uuid,uuid,uuid,uuid)') IS NOT NULL
--    AND EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'guard_cms_media_transition'
--                AND tgrelid = pg_catalog.to_regclass('public.media_assets'));
-- Check ends
-- The matching rollback seals the receipts for reapplication.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS private.cms_media_intakes (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  locale text NOT NULL DEFAULT 'en' CHECK (locale = 'en'),
  actor_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  asset_id uuid NOT NULL,
  expected_source_sha256 text NOT NULL CHECK (expected_source_sha256 ~ '^[0-9a-f]{64}$'),
  details jsonb NOT NULL CHECK (
    pg_catalog.jsonb_typeof(details) = 'object'
    AND details ?& ARRAY['alt','credit','folder']
    AND details - ARRAY['alt','credit','folder'] = '{}'::jsonb
    AND pg_catalog.jsonb_typeof(details->'alt') = 'string'
    AND pg_catalog.length(pg_catalog.btrim(details->>'alt')) BETWEEN 1 AND 500
    AND pg_catalog.length(details->>'alt') <= 500
    AND pg_catalog.jsonb_typeof(details->'credit') IN ('string','null')
    AND pg_catalog.jsonb_typeof(details->'folder') IN ('string','null')
    AND coalesce(pg_catalog.length(details->>'credit'), 0) <= 500
    AND (details->>'credit' IS NULL OR details->>'credit' ~ '[^[:space:]]')
    AND coalesce(pg_catalog.length(details->>'folder'), 0) <= 500
    AND (details->>'folder' IS NULL OR details->>'folder' ~ '[^[:space:]]')
  ),
  started_at timestamptz NOT NULL,
  resume_until timestamptz NOT NULL,
  failure_code text CHECK (failure_code IN ('size','type','source','invalid','abandoned')),
  source_checked_at timestamptz,
  registered_at timestamptz,
  PRIMARY KEY (tenant_id, locale, actor_id, operation_id),
  UNIQUE (tenant_id, locale, asset_id),
  FOREIGN KEY (tenant_id, asset_id) REFERENCES public.media_assets (tenant_id, id) ON DELETE RESTRICT,
  CHECK (pg_catalog.isfinite(started_at) AND pg_catalog.isfinite(resume_until)
         AND resume_until = started_at + interval '24 hours')
);
CREATE INDEX IF NOT EXISTS cms_media_intakes_actor ON private.cms_media_intakes (tenant_id, actor_id, started_at DESC);
CREATE INDEX IF NOT EXISTS cms_media_intakes_open ON private.cms_media_intakes (tenant_id, actor_id, resume_until)
  WHERE registered_at IS NULL AND failure_code IS NULL;
ALTER TABLE private.cms_media_intakes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.cms_media_intakes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.cms_media_intakes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT (tenant_id, actor_id, assignment_id, operation_id, asset_id,
                      expected_source_sha256, details, started_at, resume_until),
      UPDATE (failure_code) ON private.cms_media_intakes TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.cms_media_intakes FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

CREATE FUNCTION tenant_guard.start_cms_media_upload(
  p_tenant_id uuid, p_operation_id uuid, p_byte_size bigint, p_mime_type text, p_sha256 text, p_details jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c tenant_guard.command_context;
  r private.cms_media_intakes;
  a public.media_assets;
  result text;
  started timestamptz;
BEGIN
  c := tenant_guard.begin_human_command(p_tenant_id, 'web_studio.edit');
  IF p_operation_id IS NULL OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' OR p_details IS NULL THEN
    RAISE EXCEPTION 'Invalid upload request' USING ERRCODE = '22023';
  END IF;
  -- Serialize both first use and the outstanding count for this uploader.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(c.tenant_id::text || c.actor_id::text, 1388));
  c := tenant_guard.begin_human_command(p_tenant_id, 'web_studio.edit');
  SELECT * INTO r FROM private.cms_media_intakes
   WHERE tenant_id = c.tenant_id AND locale = 'en' AND actor_id = c.actor_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF r.assignment_id <> c.assignment_id THEN
      RAISE EXCEPTION 'Upload unavailable' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO STRICT a FROM public.media_assets
      WHERE tenant_id = c.tenant_id AND id = r.asset_id AND created_by = c.actor_id FOR UPDATE;
    result := CASE
      WHEN a.declared_byte_size IS DISTINCT FROM p_byte_size OR a.declared_mime_type IS DISTINCT FROM p_mime_type
        OR r.expected_source_sha256 IS DISTINCT FROM p_sha256 OR r.details IS DISTINCT FROM p_details THEN 'conflict'
      WHEN a.status <> 'uploading' OR pg_catalog.clock_timestamp() >= r.resume_until THEN 'closed'
      ELSE 'replay' END;
  ELSE
    IF (SELECT count(*) FROM private.cms_media_intakes AS i
        JOIN public.media_assets AS m ON m.tenant_id = i.tenant_id AND m.id = i.asset_id
        WHERE i.tenant_id = c.tenant_id AND i.actor_id = c.actor_id AND i.registered_at IS NULL
          AND i.failure_code IS NULL AND i.resume_until > pg_catalog.clock_timestamp()
          AND m.status IN ('uploading','ready')) >= 50 THEN
      RETURN '{"outcome":"limit"}'::jsonb;
    END IF;
    r.asset_id := (tenant_guard.start_media_upload(p_tenant_id, p_byte_size, p_mime_type)->>'asset_id')::uuid;
    SELECT * INTO STRICT a FROM public.media_assets WHERE tenant_id = c.tenant_id AND id = r.asset_id;
    started := a.created_at;
    INSERT INTO private.cms_media_intakes
      (tenant_id, actor_id, assignment_id, operation_id, asset_id, expected_source_sha256, details, started_at, resume_until)
      VALUES (c.tenant_id, c.actor_id, c.assignment_id, p_operation_id, a.id, p_sha256, p_details, started, started + interval '24 hours')
      RETURNING * INTO r;
    result := 'created';
  END IF;
  RETURN pg_catalog.jsonb_build_object('outcome', result, 'operationId', r.operation_id, 'assetId', a.id,
    'byteSize', a.declared_byte_size, 'mimeType', a.declared_mime_type, 'details', r.details);
END $$;

CREATE FUNCTION tenant_guard.cms_media_uploads(p_tenant_id uuid, p_operation_id uuid, p_asset_id uuid)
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
      'status', CASE
        WHEN a.status IN ('uploading','failed') AND i.failure_code IS NULL
          AND i.resume_until <= pg_catalog.clock_timestamp() THEN 'expired'
        ELSE a.status END,
      'reason', i.failure_code, 'registered', i.registered_at IS NOT NULL
    ) AS entry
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

CREATE FUNCTION tenant_guard.abandon_cms_media_upload(p_tenant_id uuid, p_operation_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c tenant_guard.command_context;
  asset uuid;
  state text;
BEGIN
  c := tenant_guard.begin_human_command(p_tenant_id, 'web_studio.edit');
  PERFORM private.share_lock_tenant(c.tenant_id);
  PERFORM 1 FROM authz.memberships WHERE id = c.assignment_id AND tenant_id = c.tenant_id FOR SHARE;
  SELECT a.id, a.status INTO STRICT asset, state
    FROM public.media_assets a JOIN private.cms_media_intakes i ON i.tenant_id = a.tenant_id AND i.asset_id = a.id
   WHERE i.tenant_id = c.tenant_id AND i.locale = 'en' AND i.actor_id = c.actor_id AND i.assignment_id = c.assignment_id
     AND i.operation_id = p_operation_id AND a.created_by = c.actor_id FOR UPDATE OF a;
  IF state = 'uploading' THEN
    PERFORM tenant_guard.delete_media_asset(c.tenant_id, asset);
    UPDATE private.cms_media_intakes SET failure_code = 'abandoned'
     WHERE tenant_id = c.tenant_id AND locale = 'en' AND asset_id = asset;
    RETURN 'deleted';
  END IF;
  RETURN state;
END $$;

CREATE FUNCTION public.start_cms_media_upload(
  p_tenant_id uuid, p_operation_id uuid, p_byte_size bigint, p_mime_type text, p_sha256 text, p_details jsonb
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.start_cms_media_upload(p_tenant_id, p_operation_id, p_byte_size, p_mime_type, p_sha256, p_details);
$$;
CREATE FUNCTION public.cms_media_uploads(p_tenant_id uuid, p_operation_id uuid, p_asset_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.cms_media_uploads(p_tenant_id, p_operation_id, p_asset_id);
$$;
CREATE FUNCTION public.abandon_cms_media_upload(p_tenant_id uuid, p_operation_id uuid)
RETURNS text LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.abandon_cms_media_upload(p_tenant_id, p_operation_id);
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.start_cms_media_upload(uuid,uuid,bigint,text,text,jsonb), public.start_cms_media_upload(uuid,uuid,bigint,text,text,jsonb),
  tenant_guard.cms_media_uploads(uuid,uuid,uuid), public.cms_media_uploads(uuid,uuid,uuid),
  tenant_guard.abandon_cms_media_upload(uuid,uuid), public.abandon_cms_media_upload(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  tenant_guard.start_cms_media_upload(uuid,uuid,bigint,text,text,jsonb), public.start_cms_media_upload(uuid,uuid,bigint,text,text,jsonb),
  tenant_guard.cms_media_uploads(uuid,uuid,uuid), public.cms_media_uploads(uuid,uuid,uuid),
  tenant_guard.abandon_cms_media_upload(uuid,uuid), public.abandon_cms_media_upload(uuid,uuid)
  TO authenticated;

ALTER FUNCTION tenant_guard.start_cms_media_upload(uuid,uuid,bigint,text,text,jsonb) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.cms_media_uploads(uuid,uuid,uuid) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.abandon_cms_media_upload(uuid,uuid) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION private.guard_cms_media_transition() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r private.cms_media_intakes;
BEGIN
  SELECT * INTO r FROM private.cms_media_intakes
    WHERE tenant_id = OLD.tenant_id AND locale = 'en' AND asset_id = OLD.id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF NEW.status = 'deleted' AND (r.actor_id IS DISTINCT FROM auth.uid()
      OR r.assignment_id IS DISTINCT FROM (SELECT membership_id FROM authz.request_assignment())) THEN
    RAISE EXCEPTION 'Upload unavailable' USING ERRCODE = '42501';
  END IF;
  IF NEW.status = 'ready' AND (r.source_checked_at IS NULL OR r.resume_until <= pg_catalog.clock_timestamp()
      OR NOT EXISTS (SELECT 1 FROM public.tenants t JOIN authz.memberships m ON t.id = m.tenant_id
        WHERE m.id = r.assignment_id AND m.user_id = r.actor_id AND m.tenant_id = r.tenant_id
          AND m.is_active AND m.revoked_at IS NULL AND t.status = 'active'
          AND 'web_studio.edit' = ANY(authz.assignment_capabilities(m.id)) FOR SHARE OF t, m NOWAIT)) THEN
    RAISE EXCEPTION 'Upload unavailable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.guard_cms_media_transition() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER guard_cms_media_transition BEFORE UPDATE OF status ON public.media_assets
  FOR EACH ROW WHEN (OLD.status = 'uploading' AND NEW.status IN ('deleted','ready'))
  EXECUTE FUNCTION private.guard_cms_media_transition();

-- Only the custody adapter supplies evidence from the downloaded object.
CREATE FUNCTION public.check_cms_media_source(
  p_tenant_id uuid, p_asset_id uuid, p_actor_id uuid, p_assignment_id uuid,
  p_byte_size bigint, p_mime_type text, p_sha256 text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  a public.media_assets;
  r private.cms_media_intakes;
  reason text;
BEGIN
  PERFORM 1 FROM public.tenants t JOIN authz.memberships m ON t.id = m.tenant_id
   WHERE t.id = p_tenant_id AND t.status = 'active' AND m.id = p_assignment_id AND m.user_id = p_actor_id
     AND m.is_active AND m.revoked_at IS NULL AND 'web_studio.edit' = ANY(authz.assignment_capabilities(m.id))
   FOR SHARE OF t, m;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Upload unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO STRICT a FROM public.media_assets AS asset
   WHERE asset.tenant_id = p_tenant_id AND asset.id = p_asset_id AND asset.created_by = p_actor_id
     AND asset.care_purpose IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ministry_media_uploads x WHERE x.tenant_id = p_tenant_id AND x.asset_id = p_asset_id)
     AND NOT EXISTS (SELECT 1 FROM public.donor_avatar_uploads x WHERE x.tenant_id = p_tenant_id AND x.asset_id = p_asset_id)
   FOR UPDATE;
  SELECT * INTO r FROM private.cms_media_intakes
   WHERE tenant_id = p_tenant_id AND locale = 'en' AND asset_id = a.id FOR UPDATE;
  IF FOUND AND (r.actor_id IS DISTINCT FROM p_actor_id OR r.assignment_id IS DISTINCT FROM p_assignment_id) THEN
    RAISE NO_DATA_FOUND;
  END IF;
  IF a.status <> 'uploading' THEN RETURN a.status; END IF;
  IF coalesce(r.resume_until, a.created_at + interval '24 hours') <= pg_catalog.clock_timestamp() THEN
    RETURN 'expired';
  END IF;
  IF p_byte_size IS NULL AND p_mime_type IS NULL AND p_sha256 IS NULL THEN RETURN 'uploading'; END IF;
  reason := CASE WHEN a.declared_byte_size IS DISTINCT FROM p_byte_size THEN 'size'
    WHEN p_mime_type IS NULL THEN 'invalid'
    WHEN a.declared_mime_type IS DISTINCT FROM p_mime_type THEN 'type'
    WHEN r.asset_id IS NOT NULL AND r.expected_source_sha256 IS DISTINCT FROM p_sha256 THEN 'source' END;
  UPDATE private.cms_media_intakes SET failure_code = reason,
    source_checked_at = CASE WHEN reason IS NULL THEN pg_catalog.clock_timestamp() END
    WHERE tenant_id = p_tenant_id AND locale = 'en' AND asset_id = p_asset_id;
  IF reason IS NOT NULL THEN
    UPDATE public.media_assets SET status = 'failed', updated_at = pg_catalog.clock_timestamp()
      WHERE tenant_id = p_tenant_id AND id = a.id;
  END IF;
  RETURN coalesce(reason, 'verified');
END $$;

-- Only the server reading the actual library record can acknowledge registration.
CREATE FUNCTION public.confirm_cms_media_registration(
  p_tenant_id uuid, p_asset_id uuid, p_actor_id uuid, p_assignment_id uuid
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.tenants t
    JOIN authz.memberships m ON m.tenant_id = t.id
    JOIN public.media_assets a ON a.tenant_id = t.id AND a.created_by = m.user_id
   WHERE a.tenant_id = p_tenant_id AND a.id = p_asset_id AND a.created_by = p_actor_id
     AND a.status = 'ready' AND t.status = 'active' AND m.id = p_assignment_id
     AND m.is_active AND m.revoked_at IS NULL AND 'web_studio.edit' = ANY(authz.assignment_capabilities(m.id))
   FOR SHARE OF t, m, a;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE private.cms_media_intakes SET registered_at = coalesce(registered_at, pg_catalog.clock_timestamp())
   WHERE tenant_id = p_tenant_id AND locale = 'en' AND asset_id = p_asset_id
     AND actor_id = p_actor_id AND assignment_id = p_assignment_id;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.check_cms_media_source(uuid,uuid,uuid,uuid,bigint,text,text),
  public.confirm_cms_media_registration(uuid,uuid,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_cms_media_source(uuid,uuid,uuid,uuid,bigint,text,text),
  public.confirm_cms_media_registration(uuid,uuid,uuid,uuid) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
