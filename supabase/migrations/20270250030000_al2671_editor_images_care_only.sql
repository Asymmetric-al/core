-- AL-2671: only Member Care staff may write into their editor-image folder.
--
-- The editor that uploads images is mounted only on Mission Control's care
-- screens, and its route, POST /api/upload/editor-image on the admin app,
-- admits only the care.access capability, which only the member_care staff
-- role carries. That route no longer writes to this bucket: it stores the
-- image in cms-media through a signed upload the server issues with its own
-- key. So no build writes document-uploads/editor/ with a signed-in token,
-- and the two write policies below still admitted every member class of the
-- organization, a donor among them.
--
-- 1. authz.caller_member_care_tenant_ids(): the tenants where the caller
--    holds a live member_care staff row under a current staff session. It
--    mirrors authz.caller_tenant_ids() (header-free, because Storage cannot
--    carry the request headers) and is marked as that function is: STABLE,
--    PARALLEL SAFE, SECURITY DEFINER, owned by postgres, empty search path,
--    executable by authenticated only.
-- 2. "editor images owner folder insert" and "editor images owner folder
--    update" keep their tenant segment bound to authz.caller_tenant_ids(),
--    as the catalog gate requires of every request-role Storage policy, and
--    also require it among that function's tenants, so they admit the same
--    class the route admits. Every other condition is unchanged. Owners keep
--    reading and deleting their own earlier uploads.
--
-- Grants: docs/security/function-execute-grants/al-2671-engagement-privacy-and-policy-hygiene-editor-images.md.
-- Rollback: rollback_20270250030000_al2671_editor_images_care_only.sql.
--
-- Check begins
-- SELECT policyname, with_check
--   FROM pg_catalog.pg_policies
--  WHERE schemaname = 'storage' AND tablename = 'objects'
--    AND policyname LIKE 'editor images owner folder %';
-- Check ends

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE FUNCTION authz.caller_member_care_tenant_ids()
RETURNS SETOF UUID
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT DISTINCT m.tenant_id
    FROM authz.memberships AS m
    JOIN public.tenants AS t ON t.id = m.tenant_id AND t.status = 'active'
   WHERE m.user_id = auth.uid()
     AND m.is_active
     AND m.revoked_at IS NULL
     AND m.role = 'staff'
     AND m.staff_role = 'member_care'
     AND (SELECT private.staff_session_is_current(auth.uid(), private.staff_request_session_id()));
$$;

ALTER FUNCTION authz.caller_member_care_tenant_ids() OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.caller_member_care_tenant_ids() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.caller_member_care_tenant_ids() TO authenticated;

ALTER POLICY "editor images owner folder insert" ON storage.objects
  WITH CHECK (
    bucket_id = 'document-uploads'
    AND (pg_catalog.string_to_array(name, '/'))[1] = 'editor'
    AND (pg_catalog.string_to_array(name, '/'))[2] IN (
      SELECT t::TEXT FROM authz.caller_tenant_ids() AS t
    )
    AND (pg_catalog.string_to_array(name, '/'))[2] IN (
      SELECT t::TEXT FROM authz.caller_member_care_tenant_ids() AS t
    )
    AND (pg_catalog.string_to_array(name, '/'))[3] = ((SELECT auth.uid()))::TEXT
    AND (pg_catalog.string_to_array(name, '/'))[4] <> ''
  );

ALTER POLICY "editor images owner folder update" ON storage.objects
  USING (
    bucket_id = 'document-uploads'
    AND owner = (SELECT auth.uid())
    AND (pg_catalog.string_to_array(name, '/'))[1] = 'editor'
    AND (pg_catalog.string_to_array(name, '/'))[2] IN (
      SELECT t::TEXT FROM authz.caller_tenant_ids() AS t
    )
    AND (pg_catalog.string_to_array(name, '/'))[2] IN (
      SELECT t::TEXT FROM authz.caller_member_care_tenant_ids() AS t
    )
    AND (pg_catalog.string_to_array(name, '/'))[3] = ((SELECT auth.uid()))::TEXT
    AND (pg_catalog.string_to_array(name, '/'))[4] <> ''
  )
  WITH CHECK (
    bucket_id = 'document-uploads'
    AND owner = (SELECT auth.uid())
    AND (pg_catalog.string_to_array(name, '/'))[1] = 'editor'
    AND (pg_catalog.string_to_array(name, '/'))[2] IN (
      SELECT t::TEXT FROM authz.caller_tenant_ids() AS t
    )
    AND (pg_catalog.string_to_array(name, '/'))[2] IN (
      SELECT t::TEXT FROM authz.caller_member_care_tenant_ids() AS t
    )
    AND (pg_catalog.string_to_array(name, '/'))[3] = ((SELECT auth.uid()))::TEXT
    AND (pg_catalog.string_to_array(name, '/'))[4] <> ''
  );

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
