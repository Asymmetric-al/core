-- Stop new preparations first. Retain the private receipt and historical proof.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION public.cms_media_preparation(uuid,uuid,uuid,uuid,text,bigint,jsonb);
DROP TRIGGER guard_picture_preparation ON public.media_assets;
DROP TRIGGER guard_picture_source ON private.cms_media_intakes;
DROP FUNCTION private.guard_picture_preparation();
DROP FUNCTION private.picture_manifest(jsonb);
ALTER TABLE private.cms_media_intakes DROP CONSTRAINT picture_preparation_clock, DROP CONSTRAINT picture_preparation_proof;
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
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.picture_progress(text,private.cms_media_intakes);
NOTIFY pgrst, 'reload schema';
COMMIT;
