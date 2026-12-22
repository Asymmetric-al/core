-- AL-3564 / AL-2671. The shared private file store: which kinds of file Core
-- keeps, the record of each file, and the cleanup of bytes nobody needs.
--
-- 1. private.file_kinds is the database half of the kind registry in
--    packages/api/src/files/kinds.ts. Each row names the capabilities that may
--    add, read and remove a file of the kind, its size limit and its types. An
--    empty list lets nobody in. private.stored_files refers to it, so a file of
--    a kind without a rule cannot exist.
-- 2. private.stored_files is the truth about a file. A row starts as
--    'uploading' with the name, type and size its uploader declared. Core's
--    server reads the bytes back and records their digest ('checked'); a
--    feature then keeps the file in the same transaction that writes its own
--    row ('ready'). A trigger refuses every other change. The object key holds
--    two random ids and is computed by the database.
-- 3. A feature uses a file through a foreign key on (tenant_id, kind, id). The
--    organization and the kind must match, and a file in use cannot be deleted.
-- 4. Deleting a file row queues its bytes in private.file_removals. An upload
--    link outlives the row it was made for, so the bytes are deleted once at
--    once and once more after the link has ended.
-- 5. Shared helpers in tenant_guard, for the guard only: require_file_right,
--    start_file, pending_file, keep_file, open_file, remove_file. Each checks
--    the caller's right to the file's kind again.
-- 6. Worker commands for service_role, each entered through tenant_guard.enter:
--    record_checked_file, discard_file, claim_file_removal and
--    finish_file_removal, with their public wrappers. public.due_file_cleanup
--    lists the work and takes turns between organizations.
-- 7. The private bucket private-files, with no storage.objects policy.
--
-- Expand only: new tables, view, functions, bucket and grants. Nothing that the
-- running release uses is changed.
-- EXPAND-EXCEPTION: The final REVOKE removes only this transaction's temporary CREATE grant on tenant_guard. The role keeps USAGE and every function privilege it had. issue=AL-3564
--
-- Locks: every table is new and empty. The two foreign keys to public.tenants
-- take SHARE ROW EXCLUSIVE on it until COMMIT, without a scan. lock_timeout is
-- 5s.
--
-- Recovery. The file is one transaction, and it is not written to run twice: a
-- second run stops at its first CREATE TABLE (42P07). If it failed or the connection was
-- lost before COMMIT, nothing was applied: run it again. This file has committed
-- when this read-only check returns true:
-- Check begins
--   SELECT to_regclass('private.file_kinds') IS NOT NULL
--      AND to_regclass('private.stored_files') IS NOT NULL
--      AND to_regclass('private.file_removals') IS NOT NULL
--      AND to_regprocedure('public.due_file_cleanup(integer)') IS NOT NULL
--      AND to_regprocedure('public.record_checked_file(uuid,text,bigint,text)') IS NOT NULL
--      AND to_regprocedure('public.discard_file(uuid,text)') IS NOT NULL
--      AND to_regprocedure('public.claim_file_removal(uuid)') IS NOT NULL
--      AND to_regprocedure('public.finish_file_removal(uuid,integer,text)') IS NOT NULL
--      AND EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'private-files' AND public IS FALSE);
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version, 20270320010000.
--
-- Grants: docs/security/function-execute-grants/al-3564-private-file-store.md.
-- Guard reach: tests/unit/acceptance/issue-2250/guard-reach/al-3564-private-file-store.json.
--
-- Down: rollback_20270320010000_al3564_private_file_store.sql, after the
-- application that uses the store is rolled back.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.file_kinds (
  kind TEXT PRIMARY KEY,
  bucket TEXT NOT NULL,
  add_by TEXT[] NOT NULL,
  read_by TEXT[] NOT NULL,
  remove_by TEXT[] NOT NULL,
  max_bytes BIGINT NOT NULL,
  content_types TEXT[] NOT NULL,
  CONSTRAINT file_kinds_kind_check CHECK (kind ~ '^[a-z][a-z0-9_]{1,62}$'),
  CONSTRAINT file_kinds_max_bytes_check CHECK (max_bytes > 0),
  CONSTRAINT file_kinds_content_types_check
    CHECK (pg_catalog.cardinality(content_types) > 0)
);

COMMENT ON TABLE private.file_kinds IS
  'Who may add, read and remove each kind of private file, and what it may hold. Mirrors packages/api/src/files/kinds.ts (AL-3564).';

ALTER TABLE private.file_kinds ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.file_kinds FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.file_kinds
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON TABLE private.file_kinds TO tenant_guard;

CREATE POLICY tenant_guard_reads_kinds
  ON private.file_kinds
  FOR SELECT
  TO tenant_guard
  USING (TRUE);

CREATE TABLE private.stored_files (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  kind TEXT NOT NULL REFERENCES private.file_kinds (kind),
  bucket TEXT NOT NULL,
  object_key TEXT NOT NULL
    GENERATED ALWAYS AS (tenant_id::TEXT || '/' || id::TEXT) STORED,
  status TEXT NOT NULL DEFAULT 'uploading',
  file_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  byte_size BIGINT NOT NULL,
  sha256 TEXT,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  upload_ends_at TIMESTAMPTZ NOT NULL
    DEFAULT (pg_catalog.now() + INTERVAL '3 hours'),
  ready_at TIMESTAMPTZ,
  CONSTRAINT stored_files_tenant_kind_id_key UNIQUE (tenant_id, kind, id),
  CONSTRAINT stored_files_status_check CHECK (
    (status = 'uploading' AND sha256 IS NULL AND ready_at IS NULL)
    OR (status = 'checked' AND sha256 IS NOT NULL AND ready_at IS NULL)
    OR (status = 'ready' AND sha256 IS NOT NULL AND ready_at IS NOT NULL)
  ),
  CONSTRAINT stored_files_sha256_check
    CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT stored_files_byte_size_check CHECK (byte_size > 0),
  CONSTRAINT stored_files_file_name_check CHECK (
    pg_catalog.char_length(file_name) BETWEEN 1 AND 255
    AND file_name !~ '[[:cntrl:]]'
  )
);

COMMENT ON COLUMN private.stored_files.upload_ends_at IS
  'After this no upload link for the file works. Storage links live two hours; the third is a margin.';

CREATE INDEX stored_files_unfinished_idx
  ON private.stored_files (upload_ends_at, id)
  WHERE status <> 'ready';

ALTER TABLE private.stored_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.stored_files FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.stored_files
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, DELETE ON TABLE private.stored_files TO tenant_guard;
GRANT INSERT (
  tenant_id, kind, bucket, file_name, content_type, byte_size, created_by
) ON TABLE private.stored_files TO tenant_guard;
GRANT UPDATE (status, sha256, ready_at)
  ON TABLE private.stored_files TO tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON private.stored_files
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TABLE private.file_removals (
  file_id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  kind TEXT NOT NULL,
  bucket TEXT NOT NULL,
  object_key TEXT NOT NULL,
  upload_ends_at TIMESTAMPTZ NOT NULL,
  queued_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  next_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  attempt INTEGER NOT NULL DEFAULT 0,
  lease_until TIMESTAMPTZ,
  problem TEXT,
  bytes_removed_at TIMESTAMPTZ,
  CONSTRAINT file_removals_attempt_check CHECK (attempt >= 0),
  CONSTRAINT file_removals_problem_check
    CHECK (problem IS NULL OR problem ~ '^[a-z0-9_]{1,64}$')
);

CREATE INDEX file_removals_open_idx
  ON private.file_removals (next_at, file_id)
  WHERE bytes_removed_at IS NULL;

ALTER TABLE private.file_removals ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.file_removals FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.file_removals
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE private.file_removals TO tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON private.file_removals
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE FUNCTION private.stored_file_is_written_once()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF (OLD.id, OLD.tenant_id, OLD.kind, OLD.bucket, OLD.file_name,
      OLD.content_type, OLD.byte_size, OLD.created_by, OLD.created_at,
      OLD.upload_ends_at)
     IS NOT DISTINCT FROM
     (NEW.id, NEW.tenant_id, NEW.kind, NEW.bucket, NEW.file_name,
      NEW.content_type, NEW.byte_size, NEW.created_by, NEW.created_at,
      NEW.upload_ends_at)
     AND (
       (OLD.status = 'uploading' AND NEW.status = 'checked')
       OR (
         OLD.status = 'checked'
         AND NEW.status = 'ready'
         AND NEW.sha256 = OLD.sha256
       )
     ) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'A stored file is written once' USING ERRCODE = '55000';
END;
$$;

ALTER FUNCTION private.stored_file_is_written_once() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.stored_file_is_written_once()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER stored_file_is_written_once
  BEFORE UPDATE ON private.stored_files
  FOR EACH ROW
  EXECUTE FUNCTION private.stored_file_is_written_once();

CREATE FUNCTION private.queue_stored_file_removal()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO private.file_removals AS r (
    file_id, tenant_id, kind, bucket, object_key, upload_ends_at
  )
  VALUES (
    OLD.id, OLD.tenant_id, OLD.kind, OLD.bucket, OLD.object_key,
    OLD.upload_ends_at
  )
  ON CONFLICT (file_id) DO UPDATE
     SET queued_at = pg_catalog.now(),
         next_at = pg_catalog.now(),
         lease_until = NULL,
         problem = NULL,
         bytes_removed_at = NULL
   WHERE r.tenant_id = EXCLUDED.tenant_id;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.queue_stored_file_removal() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.queue_stored_file_removal()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER queue_stored_file_removal
  AFTER DELETE ON private.stored_files
  FOR EACH ROW
  EXECUTE FUNCTION private.queue_stored_file_removal();

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'private-files',
  'private-files',
  FALSE,
  15728640,
  ARRAY['application/pdf', 'image/jpeg', 'image/png']
)
ON CONFLICT (id) DO UPDATE
  SET name = EXCLUDED.name,
      public = EXCLUDED.public,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE VIEW tenant_guard.file_cleanup_anchors AS
  SELECT f.id AS file_id,
         f.tenant_id,
         'discard'::TEXT AS task,
         f.upload_ends_at AS due_at
    FROM private.stored_files AS f
   WHERE f.status <> 'ready'
  UNION ALL
  SELECT r.file_id,
         r.tenant_id,
         'remove'::TEXT,
         GREATEST(r.next_at, r.lease_until)
    FROM private.file_removals AS r
   WHERE r.bytes_removed_at IS NULL;

ALTER VIEW tenant_guard.file_cleanup_anchors OWNER TO postgres;
REVOKE ALL ON tenant_guard.file_cleanup_anchors
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON tenant_guard.file_cleanup_anchors TO service_role;

CREATE FUNCTION tenant_guard.require_file_right(
  p_ctx tenant_guard.command_context,
  p_kind TEXT,
  p_action TEXT
)
RETURNS private.file_kinds
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_kind private.file_kinds%ROWTYPE;
  v_allowed TEXT[];
  v_right TEXT;
BEGIN
  SELECT k.* INTO v_kind FROM private.file_kinds AS k WHERE k.kind = p_kind;

  v_allowed := CASE p_action
    WHEN 'add' THEN v_kind.add_by
    WHEN 'read' THEN v_kind.read_by
    WHEN 'remove' THEN v_kind.remove_by
  END;

  SELECT held.capability
    INTO v_right
    FROM pg_catalog.unnest(authz.assignment_capabilities(p_ctx.assignment_id))
      AS held(capability)
   WHERE held.capability = ANY (v_allowed)
   LIMIT 1;

  IF v_right IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: the caller may not % this kind of file', p_action
      USING ERRCODE = '42501';
  END IF;

  IF p_action <> 'read' THEN
    PERFORM tenant_guard.lock_live_assignment(p_ctx, v_right);
  END IF;

  RETURN v_kind;
END;
$$;

CREATE FUNCTION tenant_guard.start_file(
  p_ctx tenant_guard.command_context,
  p_kind TEXT,
  p_file_name TEXT,
  p_content_type TEXT,
  p_byte_size BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_kind private.file_kinds%ROWTYPE;
  v_file private.stored_files%ROWTYPE;
BEGIN
  v_kind := tenant_guard.require_file_right(p_ctx, p_kind, 'add');

  IF (p_content_type = ANY (v_kind.content_types)) IS NOT TRUE THEN
    RAISE EXCEPTION 'file_type_not_allowed' USING ERRCODE = '22023';
  END IF;

  IF (p_byte_size BETWEEN 1 AND v_kind.max_bytes) IS NOT TRUE THEN
    RAISE EXCEPTION 'file_size_not_allowed' USING ERRCODE = '22023';
  END IF;

  IF (
    pg_catalog.char_length(p_file_name) BETWEEN 1 AND 255
    AND p_file_name !~ '[[:cntrl:]]'
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'file_name_not_allowed' USING ERRCODE = '22023';
  END IF;

  INSERT INTO private.stored_files (
    tenant_id, kind, bucket, file_name, content_type, byte_size, created_by
  )
  VALUES (
    p_ctx.tenant_id, v_kind.kind, v_kind.bucket, p_file_name, p_content_type,
    p_byte_size, p_ctx.actor_id
  )
  RETURNING * INTO v_file;

  RETURN pg_catalog.jsonb_build_object(
    'file_id', v_file.id,
    'bucket', v_file.bucket,
    'object_key', v_file.object_key
  );
END;
$$;

CREATE FUNCTION tenant_guard.pending_file(
  p_ctx tenant_guard.command_context,
  p_kind TEXT,
  p_file_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_file private.stored_files%ROWTYPE;
BEGIN
  PERFORM tenant_guard.require_file_right(p_ctx, p_kind, 'add');

  SELECT f.*
    INTO v_file
    FROM private.stored_files AS f
   WHERE f.tenant_id = p_ctx.tenant_id
     AND f.kind = p_kind
     AND f.id = p_file_id
     AND f.created_by = p_ctx.actor_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'File not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'file_id', v_file.id,
    'bucket', v_file.bucket,
    'object_key', v_file.object_key,
    'content_type', v_file.content_type,
    'byte_size', v_file.byte_size,
    'status', v_file.status
  );
END;
$$;

CREATE FUNCTION tenant_guard.keep_file(
  p_ctx tenant_guard.command_context,
  p_kind TEXT,
  p_file_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_file private.stored_files%ROWTYPE;
BEGIN
  PERFORM tenant_guard.require_file_right(p_ctx, p_kind, 'add');

  SELECT f.*
    INTO v_file
    FROM private.stored_files AS f
   WHERE f.tenant_id = p_ctx.tenant_id
     AND f.kind = p_kind
     AND f.id = p_file_id
     AND f.created_by = p_ctx.actor_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'File not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_file.status <> 'checked'
     OR v_file.upload_ends_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'file_not_checked' USING ERRCODE = '55000';
  END IF;

  UPDATE private.stored_files AS f
     SET status = 'ready',
         ready_at = pg_catalog.clock_timestamp()
   WHERE f.tenant_id = p_ctx.tenant_id
     AND f.id = p_file_id;
END;
$$;

CREATE FUNCTION tenant_guard.open_file(
  p_ctx tenant_guard.command_context,
  p_kind TEXT,
  p_file_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_file private.stored_files%ROWTYPE;
BEGIN
  PERFORM tenant_guard.require_file_right(p_ctx, p_kind, 'read');

  SELECT f.*
    INTO v_file
    FROM private.stored_files AS f
   WHERE f.tenant_id = p_ctx.tenant_id
     AND f.kind = p_kind
     AND f.id = p_file_id
     AND f.status = 'ready';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'File not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'file_id', v_file.id,
    'bucket', v_file.bucket,
    'object_key', v_file.object_key,
    'file_name', v_file.file_name,
    'content_type', v_file.content_type,
    'byte_size', v_file.byte_size
  );
END;
$$;

CREATE FUNCTION tenant_guard.remove_file(
  p_ctx tenant_guard.command_context,
  p_kind TEXT,
  p_file_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.require_file_right(p_ctx, p_kind, 'remove');

  BEGIN
    DELETE FROM private.stored_files AS f
     WHERE f.tenant_id = p_ctx.tenant_id
       AND f.kind = p_kind
       AND f.id = p_file_id
       AND f.status = 'ready';
  EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN
    RAISE EXCEPTION 'file_in_use' USING ERRCODE = '55000';
  END;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'File not found' USING ERRCODE = 'P0002';
  END IF;
END;
$$;

ALTER FUNCTION tenant_guard.require_file_right(tenant_guard.command_context, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION tenant_guard.start_file(tenant_guard.command_context, TEXT, TEXT, TEXT, BIGINT) OWNER TO postgres;
ALTER FUNCTION tenant_guard.pending_file(tenant_guard.command_context, TEXT, UUID) OWNER TO postgres;
ALTER FUNCTION tenant_guard.keep_file(tenant_guard.command_context, TEXT, UUID) OWNER TO postgres;
ALTER FUNCTION tenant_guard.open_file(tenant_guard.command_context, TEXT, UUID) OWNER TO postgres;
ALTER FUNCTION tenant_guard.remove_file(tenant_guard.command_context, TEXT, UUID) OWNER TO postgres;

REVOKE ALL ON FUNCTION tenant_guard.require_file_right(tenant_guard.command_context, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.start_file(tenant_guard.command_context, TEXT, TEXT, TEXT, BIGINT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.pending_file(tenant_guard.command_context, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.keep_file(tenant_guard.command_context, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.open_file(tenant_guard.command_context, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.remove_file(tenant_guard.command_context, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

GRANT EXECUTE ON FUNCTION tenant_guard.require_file_right(tenant_guard.command_context, TEXT, TEXT) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.start_file(tenant_guard.command_context, TEXT, TEXT, TEXT, BIGINT) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.pending_file(tenant_guard.command_context, TEXT, UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.keep_file(tenant_guard.command_context, TEXT, UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.open_file(tenant_guard.command_context, TEXT, UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.remove_file(tenant_guard.command_context, TEXT, UUID) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.record_checked_file(
  p_tenant_id UUID,
  p_file_id UUID,
  p_content_type TEXT,
  p_byte_size BIGINT,
  p_sha256 TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_file private.stored_files%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT f.*
    INTO v_file
    FROM private.stored_files AS f
   WHERE f.tenant_id = p_tenant_id
     AND f.id = p_file_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'File not found' USING ERRCODE = 'P0002';
  END IF;

  IF (
    v_file.content_type = p_content_type
    AND v_file.byte_size = p_byte_size
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'file_content_differs' USING ERRCODE = '22023';
  END IF;

  IF v_file.status = 'uploading' THEN
    UPDATE private.stored_files AS f
       SET status = 'checked',
           sha256 = p_sha256
     WHERE f.tenant_id = p_tenant_id
       AND f.id = p_file_id;
  ELSIF v_file.sha256 IS DISTINCT FROM p_sha256 THEN
    RAISE EXCEPTION 'A stored file is written once' USING ERRCODE = '55000';
  END IF;

  RETURN pg_catalog.jsonb_build_object('checked', TRUE);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.record_checked_file(UUID, UUID, TEXT, BIGINT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.record_checked_file(UUID, UUID, TEXT, BIGINT, TEXT) TO service_role;

CREATE FUNCTION tenant_guard.discard_file(
  p_tenant_id UUID,
  p_file_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  DELETE FROM private.stored_files AS f
   WHERE f.tenant_id = p_tenant_id
     AND f.id = p_file_id
     AND (
       (p_reason = 'refused' AND f.status = 'uploading')
       OR (
         p_reason = 'abandoned'
         AND f.status <> 'ready'
         AND f.upload_ends_at <= pg_catalog.clock_timestamp()
       )
     );

  RETURN pg_catalog.jsonb_build_object('discarded', FOUND);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.discard_file(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.discard_file(UUID, UUID, TEXT) TO service_role;

CREATE FUNCTION tenant_guard.claim_file_removal(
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
  v_removal private.file_removals%ROWTYPE;
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT r.*
    INTO v_removal
    FROM private.file_removals AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.file_id = p_file_id
     AND r.bytes_removed_at IS NULL
     FOR UPDATE SKIP LOCKED;

  v_now := pg_catalog.clock_timestamp();

  IF NOT FOUND
     OR v_removal.next_at > v_now
     OR v_removal.lease_until > v_now THEN
    RETURN NULL;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.stored_files AS f
     WHERE f.tenant_id = p_tenant_id
       AND f.id = p_file_id
  ) THEN
    DELETE FROM private.file_removals AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.file_id = p_file_id;

    RETURN NULL;
  END IF;

  UPDATE private.file_removals AS r
     SET attempt = r.attempt + 1,
         lease_until = v_now + INTERVAL '5 minutes'
   WHERE r.tenant_id = p_tenant_id
     AND r.file_id = p_file_id;

  RETURN pg_catalog.jsonb_build_object(
    'bucket', v_removal.bucket,
    'object_key', v_removal.object_key,
    'attempt', v_removal.attempt + 1
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.claim_file_removal(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.claim_file_removal(UUID, UUID) TO service_role;

CREATE FUNCTION tenant_guard.finish_file_removal(
  p_tenant_id UUID,
  p_file_id UUID,
  p_attempt INTEGER,
  p_problem TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_removal private.file_removals%ROWTYPE;
  v_now TIMESTAMPTZ;
  v_done BOOLEAN;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT r.*
    INTO v_removal
    FROM private.file_removals AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.file_id = p_file_id
     FOR UPDATE;

  v_now := pg_catalog.clock_timestamp();

  IF (
    v_removal.attempt = p_attempt
    AND v_removal.lease_until > v_now
    AND v_removal.bytes_removed_at IS NULL
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'This removal attempt has ended' USING ERRCODE = '55000';
  END IF;

  v_done := p_problem IS NULL AND v_removal.upload_ends_at <= v_now;

  UPDATE private.file_removals AS r
     SET lease_until = NULL,
         problem = p_problem,
         bytes_removed_at = CASE WHEN v_done THEN v_now END,
         next_at = CASE
           WHEN p_problem IS NULL THEN GREATEST(r.next_at, r.upload_ends_at)
           ELSE v_now + LEAST(
             INTERVAL '5 minutes' * pg_catalog.power(2, LEAST(p_attempt, 10)),
             INTERVAL '1 day'
           )
         END
   WHERE r.tenant_id = p_tenant_id
     AND r.file_id = p_file_id;

  RETURN pg_catalog.jsonb_build_object('done', v_done);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.finish_file_removal(UUID, UUID, INTEGER, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.finish_file_removal(UUID, UUID, INTEGER, TEXT) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.due_file_cleanup(p_limit INTEGER)
RETURNS TABLE (file_id UUID, task TEXT)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT due.file_id, due.task
    FROM (
      SELECT a.file_id,
             a.task,
             a.due_at,
             pg_catalog.row_number() OVER (
               PARTITION BY a.tenant_id
               ORDER BY a.due_at, a.file_id
             ) AS turn
        FROM tenant_guard.file_cleanup_anchors AS a
       WHERE a.due_at <= pg_catalog.clock_timestamp()
    ) AS due
   ORDER BY due.turn, due.due_at, due.file_id
   LIMIT p_limit;
$$;

ALTER FUNCTION public.due_file_cleanup(INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.due_file_cleanup(INTEGER)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.due_file_cleanup(INTEGER) TO service_role;

CREATE FUNCTION public.record_checked_file(
  p_file_id UUID,
  p_content_type TEXT,
  p_byte_size BIGINT,
  p_sha256 TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT a.tenant_id
    INTO v_tenant_id
    FROM tenant_guard.file_cleanup_anchors AS a
   WHERE a.file_id = p_file_id
     AND a.task = 'discard';

  IF v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'File not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN tenant_guard.record_checked_file(
    v_tenant_id, p_file_id, p_content_type, p_byte_size, p_sha256
  );
END;
$$;

ALTER FUNCTION public.record_checked_file(UUID, TEXT, BIGINT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_checked_file(UUID, TEXT, BIGINT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.record_checked_file(UUID, TEXT, BIGINT, TEXT) TO service_role;

CREATE FUNCTION public.discard_file(p_file_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT a.tenant_id
    INTO v_tenant_id
    FROM tenant_guard.file_cleanup_anchors AS a
   WHERE a.file_id = p_file_id
     AND a.task = 'discard';

  IF v_tenant_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('discarded', FALSE);
  END IF;

  RETURN tenant_guard.discard_file(v_tenant_id, p_file_id, p_reason);
END;
$$;

ALTER FUNCTION public.discard_file(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.discard_file(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.discard_file(UUID, TEXT) TO service_role;

CREATE FUNCTION public.claim_file_removal(p_file_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT a.tenant_id
    INTO v_tenant_id
    FROM tenant_guard.file_cleanup_anchors AS a
   WHERE a.file_id = p_file_id
     AND a.task = 'remove';

  IF v_tenant_id IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN tenant_guard.claim_file_removal(v_tenant_id, p_file_id);
END;
$$;

ALTER FUNCTION public.claim_file_removal(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_file_removal(UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.claim_file_removal(UUID) TO service_role;

CREATE FUNCTION public.finish_file_removal(
  p_file_id UUID,
  p_attempt INTEGER,
  p_problem TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT a.tenant_id
    INTO v_tenant_id
    FROM tenant_guard.file_cleanup_anchors AS a
   WHERE a.file_id = p_file_id
     AND a.task = 'remove';

  IF v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'This removal attempt has ended' USING ERRCODE = '55000';
  END IF;

  RETURN tenant_guard.finish_file_removal(
    v_tenant_id, p_file_id, p_attempt, p_problem
  );
END;
$$;

ALTER FUNCTION public.finish_file_removal(UUID, INTEGER, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.finish_file_removal(UUID, INTEGER, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.finish_file_removal(UUID, INTEGER, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
