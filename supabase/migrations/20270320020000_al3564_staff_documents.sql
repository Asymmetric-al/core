-- AL-3564 / AL-2671. Staff documents: the first kind of file in the shared
-- private file store. A tenant administrator adds a handbook, a policy or a
-- form, and every staff member of the organization can download it.
--
-- 1. The kind staff_document in private.file_kinds. Adding and removing needs
--    people.manage_members, which tenant administrators hold. Reading needs
--    admin.dashboard.access, which all staff hold.
-- 2. private.staff_documents, one row for each document. Its foreign key keeps
--    the file in the same organization and of this kind, and keeps the file
--    from being deleted while the row exists.
-- 3. Six commands in tenant_guard with their public wrappers:
--    start_staff_document, pending_staff_document, add_staff_document,
--    list_staff_documents, open_staff_document and remove_staff_document.
--    Adding and removing write to public.audit_logs. The person who added a
--    file may repeat add_staff_document with the same title, for a browser that
--    never got the first answer: it changes nothing and writes no second entry.
--
-- Expand only: a row in a table that 20270320010000 created, a new table, new
-- functions and grants.
-- EXPAND-EXCEPTION: The final REVOKE removes only this transaction's temporary CREATE grant on tenant_guard. The role keeps USAGE and every function privilege it had. issue=AL-3564
--
-- Locks: the new table is empty. Its foreign key to public.tenants takes SHARE
-- ROW EXCLUSIVE on it until COMMIT, without a scan. lock_timeout is 5s.
--
-- Recovery. The file is one transaction, and it is not written to run twice: a
-- second run stops at its first INSERT (23505). If it failed or the connection was
-- lost before COMMIT, nothing was applied: run it again. This file has committed
-- when this read-only check returns true:
-- Check begins
--   SELECT to_regclass('private.staff_documents') IS NOT NULL
--      AND to_regprocedure('public.start_staff_document(text,text,bigint)') IS NOT NULL
--      AND to_regprocedure('public.remove_staff_document(uuid)') IS NOT NULL
--      AND EXISTS (SELECT 1 FROM private.file_kinds WHERE kind = 'staff_document');
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version, 20270320020000.
--
-- Grants: docs/security/function-execute-grants/al-3564-private-file-store.md.
--
-- Down: rollback_20270320020000_al3564_staff_documents.sql, after the
-- application that calls the commands is rolled back.

BEGIN;
SET LOCAL lock_timeout = '5s';

INSERT INTO private.file_kinds (
  kind, bucket, add_by, read_by, remove_by, max_bytes, content_types
)
VALUES (
  'staff_document',
  'private-files',
  ARRAY['people.manage_members'],
  ARRAY['admin.dashboard.access'],
  ARRAY['people.manage_members'],
  15728640,
  ARRAY['application/pdf', 'image/jpeg', 'image/png']
);

CREATE TABLE private.staff_documents (
  file_id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  file_kind TEXT NOT NULL GENERATED ALWAYS AS ('staff_document') STORED,
  title TEXT NOT NULL,
  added_by UUID NOT NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT staff_documents_file_fk
    FOREIGN KEY (tenant_id, file_kind, file_id)
    REFERENCES private.stored_files (tenant_id, kind, id)
    ON DELETE RESTRICT,
  CONSTRAINT staff_documents_title_check CHECK (
    pg_catalog.char_length(pg_catalog.btrim(title)) BETWEEN 1 AND 160
    AND title !~ '[[:cntrl:]]'
  )
);

CREATE INDEX staff_documents_tenant_idx
  ON private.staff_documents (tenant_id);

ALTER TABLE private.staff_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.staff_documents FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.staff_documents
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, DELETE ON TABLE private.staff_documents TO tenant_guard;
GRANT INSERT (file_id, tenant_id, title, added_by)
  ON TABLE private.staff_documents TO tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON private.staff_documents
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.start_staff_document(
  p_tenant_id UUID,
  p_file_name TEXT,
  p_content_type TEXT,
  p_byte_size BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');

  RETURN tenant_guard.start_file(
    v_ctx, 'staff_document', p_file_name, p_content_type, p_byte_size
  );
END;
$$;

CREATE FUNCTION tenant_guard.pending_staff_document(
  p_tenant_id UUID,
  p_file_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');

  RETURN tenant_guard.pending_file(v_ctx, 'staff_document', p_file_id);
END;
$$;

CREATE FUNCTION tenant_guard.add_staff_document(
  p_tenant_id UUID,
  p_file_id UUID,
  p_title TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_same_title BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');

  IF (
    pg_catalog.char_length(pg_catalog.btrim(p_title)) BETWEEN 1 AND 160
    AND p_title !~ '[[:cntrl:]]'
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'title_not_allowed' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
     FROM private.stored_files AS f
    WHERE f.tenant_id = v_ctx.tenant_id
      AND f.id = p_file_id
      FOR UPDATE;

  SELECT d.title = pg_catalog.btrim(p_title)
    INTO v_same_title
    FROM private.staff_documents AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.file_id = p_file_id
     AND d.added_by = v_ctx.actor_id;

  IF v_same_title THEN
    RETURN pg_catalog.jsonb_build_object('file_id', p_file_id);
  ELSIF FOUND THEN
    RAISE EXCEPTION 'already_added' USING ERRCODE = '55000';
  END IF;

  PERFORM tenant_guard.keep_file(v_ctx, 'staff_document', p_file_id);

  INSERT INTO private.staff_documents (file_id, tenant_id, title, added_by)
  VALUES (p_file_id, v_ctx.tenant_id, pg_catalog.btrim(p_title), v_ctx.actor_id);

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  SELECT v_ctx.tenant_id,
         v_ctx.actor_id,
         'staff_document.added',
         'staff_document',
         p_file_id::TEXT,
         pg_catalog.jsonb_build_object(
           'assignment_id', v_ctx.assignment_id,
           'content_type', f.content_type,
           'byte_size', f.byte_size,
           'sha256', f.sha256
         )
    FROM private.stored_files AS f
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.id = p_file_id;

  RETURN pg_catalog.jsonb_build_object('file_id', p_file_id);
END;
$$;

CREATE FUNCTION tenant_guard.list_staff_documents(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.require_file_right(v_ctx, 'staff_document', 'read');

  RETURN (
    SELECT COALESCE(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'file_id', d.file_id,
                 'title', d.title,
                 'content_type', f.content_type,
                 'byte_size', f.byte_size,
                 'added_at', d.added_at
               )
               ORDER BY pg_catalog.lower(d.title), d.file_id
             ),
             '[]'::JSONB
           )
      FROM private.staff_documents AS d
      JOIN private.stored_files AS f
        ON f.tenant_id = d.tenant_id
       AND f.id = d.file_id
     WHERE d.tenant_id = v_ctx.tenant_id
  );
END;
$$;

CREATE FUNCTION tenant_guard.open_staff_document(
  p_tenant_id UUID,
  p_file_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');

  RETURN tenant_guard.open_file(v_ctx, 'staff_document', p_file_id);
END;
$$;

CREATE FUNCTION tenant_guard.remove_staff_document(
  p_tenant_id UUID,
  p_file_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');

  DELETE FROM private.staff_documents AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.file_id = p_file_id;

  PERFORM tenant_guard.remove_file(v_ctx, 'staff_document', p_file_id);

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'staff_document.removed',
    'staff_document',
    p_file_id::TEXT,
    pg_catalog.jsonb_build_object('assignment_id', v_ctx.assignment_id)
  );

  RETURN pg_catalog.jsonb_build_object('file_id', p_file_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.start_staff_document(UUID, TEXT, TEXT, BIGINT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.pending_staff_document(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.add_staff_document(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.list_staff_documents(UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.open_staff_document(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.remove_staff_document(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

GRANT EXECUTE ON FUNCTION tenant_guard.start_staff_document(UUID, TEXT, TEXT, BIGINT) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.pending_staff_document(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.add_staff_document(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.list_staff_documents(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.open_staff_document(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.remove_staff_document(UUID, UUID) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.start_staff_document(
  p_file_name TEXT,
  p_content_type TEXT,
  p_byte_size BIGINT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.start_staff_document(
    authz.request_tenant_id(), p_file_name, p_content_type, p_byte_size
  );
$$;

CREATE FUNCTION public.pending_staff_document(p_file_id UUID)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.pending_staff_document(authz.request_tenant_id(), p_file_id);
$$;

CREATE FUNCTION public.add_staff_document(p_file_id UUID, p_title TEXT)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.add_staff_document(authz.request_tenant_id(), p_file_id, p_title);
$$;

CREATE FUNCTION public.list_staff_documents()
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.list_staff_documents(authz.request_tenant_id());
$$;

CREATE FUNCTION public.open_staff_document(p_file_id UUID)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.open_staff_document(authz.request_tenant_id(), p_file_id);
$$;

CREATE FUNCTION public.remove_staff_document(p_file_id UUID)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.remove_staff_document(authz.request_tenant_id(), p_file_id);
$$;

ALTER FUNCTION public.start_staff_document(TEXT, TEXT, BIGINT) OWNER TO postgres;
ALTER FUNCTION public.pending_staff_document(UUID) OWNER TO postgres;
ALTER FUNCTION public.add_staff_document(UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION public.list_staff_documents() OWNER TO postgres;
ALTER FUNCTION public.open_staff_document(UUID) OWNER TO postgres;
ALTER FUNCTION public.remove_staff_document(UUID) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.start_staff_document(TEXT, TEXT, BIGINT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION public.pending_staff_document(UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION public.add_staff_document(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION public.list_staff_documents() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION public.open_staff_document(UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION public.remove_staff_document(UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

GRANT EXECUTE ON FUNCTION public.start_staff_document(TEXT, TEXT, BIGINT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pending_staff_document(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.add_staff_document(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_staff_documents() TO authenticated;
GRANT EXECUTE ON FUNCTION public.open_staff_document(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_staff_document(UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
