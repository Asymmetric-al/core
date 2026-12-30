-- AL-1388. Roll back callers first. Keep the private receipts and keys for
-- forward recovery, sealed behind forced RLS with no policy or request grant.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TRIGGER guard_cms_media_transition ON public.media_assets;
DROP FUNCTION private.guard_cms_media_transition();
DROP FUNCTION public.abandon_cms_media_upload(uuid,uuid);
DROP FUNCTION public.cms_media_uploads(uuid,uuid,uuid);
DROP FUNCTION public.start_cms_media_upload(uuid,uuid,bigint,text,text,jsonb);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.abandon_cms_media_upload(uuid,uuid);
DROP FUNCTION tenant_guard.cms_media_uploads(uuid,uuid,uuid);
DROP FUNCTION tenant_guard.start_cms_media_upload(uuid,uuid,bigint,text,text,jsonb);
RESET ROLE;
DROP FUNCTION IF EXISTS public.check_cms_media_source(uuid,uuid,uuid,uuid,bigint,text,text);
DROP FUNCTION IF EXISTS public.confirm_cms_media_registration(uuid,uuid,uuid,uuid);
DROP POLICY tenant_guard_isolation ON private.cms_media_intakes;
REVOKE INSERT (tenant_id, actor_id, assignment_id, operation_id, asset_id,
               expected_source_sha256, details, started_at, resume_until),
       UPDATE (failure_code) ON private.cms_media_intakes FROM tenant_guard;
REVOKE ALL ON private.cms_media_intakes FROM tenant_guard;
COMMIT;
