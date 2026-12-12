-- Rollback of 20270158030000_al2671_editor_images_care_only.sql: the two
-- editor-folder write policies take their tenant segment from
-- authz.caller_tenant_ids() again, as 20261119135300 wrote them, and the
-- member-care helper is dropped.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER POLICY "editor images owner folder insert" ON storage.objects
  WITH CHECK (
    bucket_id = 'document-uploads'
    AND (pg_catalog.string_to_array(name, '/'))[1] = 'editor'
    AND (pg_catalog.string_to_array(name, '/'))[2] IN (
      SELECT t::TEXT FROM authz.caller_tenant_ids() AS t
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
    AND (pg_catalog.string_to_array(name, '/'))[3] = ((SELECT auth.uid()))::TEXT
    AND (pg_catalog.string_to_array(name, '/'))[4] <> ''
  );

DROP FUNCTION authz.caller_member_care_tenant_ids();

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
