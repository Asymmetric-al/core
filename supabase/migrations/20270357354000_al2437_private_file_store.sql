-- EXPAND-EXCEPTION: The REVOKE takes UPDATE, DELETE and TRUNCATE on public.audit_logs from service_role, so that the record of openings is append-only. The running release only selects and inserts there with that role, and no function in the database updates, deletes or truncates that table. issue=AL-2437
-- AL-2437 (tasks 2.1, 2.2 and 2.6 of add-files-documents). The private file
-- store: which kinds of private file Core keeps, the record of each file, its
-- holds, the record of every opening, and the cleanup of uploads that were
-- never kept. Reworked from AL-3564. How to use it: docs/security/private-files.md.
--
-- 1. private.file_kinds is the database half of the registry in
--    packages/api/src/files/kinds.ts. A row names the capabilities that may
--    add, read and hold a file of the kind, its size limit, its types and the
--    name of its retention class. An empty list lets nobody in. This file adds
--    no kind: the first one comes with the first use, AL-1086. A kind can name
--    only the bucket private-files, which the second copy covers.
-- 2. private.stored_files is the truth about a file. A row starts as
--    'uploading' with the name, type and size its uploader declared. Core's
--    server reads the bytes back and records their digest and the generation
--    of the stored object ('checked'); a feature then keeps the file in the
--    transaction that writes its own row ('ready'), if the object is still
--    that generation. A trigger refuses every other change. One person has at
--    most 20 uploads that are not kept and whose link still works, refused
--    ones included ("Repeated calls cannot mint unbounded grants",
--    AC29-D03-02): enough for a year of monthly statements and some mistakes.
-- 3. A kept file cannot be deleted, by anybody: private.stored_file_is_kept
--    answers no_disposal_rule. That is for now. The organization's own records
--    actors decide how long files are kept ("Authorized tenant records actors
--    can perform supported policy work without an Asym approval ticket",
--    Q66-C06), and the policy function that takes their decision (REQ29-E15)
--    does not exist yet. The accepted texts name no period (REQ29-D12: "No
--    universal number of years ... is introduced"), so the retention class is
--    a name without one. Until then a kept file stops the deletion of its
--    organization and an erasure request for the file.
-- 4. private.file_holds has one row for each hold, with who placed it, when and
--    why, and the same for its release. Not a flag on the file: "Each
--    independent source obligation and hold remains separately attributable"
--    (AC29-D12-01).
-- 5. tenant_guard.open_file writes one public.audit_logs row for every opening
--    it allows or refuses, in the transaction that answers. It answers a
--    refusal and does not raise one, because an error would undo the record.
--    This file takes UPDATE, DELETE and TRUNCATE on public.audit_logs from
--    service_role, which Supabase's default grants gave it: no role that
--    requests or jobs use can then change or delete a record.
-- 6. Deleting an unkept row queues its bytes in private.file_removals. An
--    upload link outlives its row, so the bytes are deleted at once, once more
--    after the link has ended, and a last time one day later for an upload that
--    began in time and ended late. A removal whose file still has a row is
--    dropped and deletes nothing.
-- 7. Helpers for the guard only: file_right, require_file_right, start_file,
--    pending_file, keep_file, record_file_opening, open_file, hold_file and
--    release_file_hold. Worker commands for service_role, each entered through
--    tenant_guard.enter: record_checked_file, discard_file, claim_file_removal
--    and finish_file_removal, with public wrappers. public.due_file_cleanup
--    lists the work and takes turns between organizations.
-- 8. The private bucket private-files, with no storage.objects policy.
--
-- Expand only: new tables, view, functions, bucket and grants. Nothing that the
-- running release uses is changed: with service_role it only reads and inserts
-- audit rows, and no function that runs as service_role changes one.
--
-- Locks: every table is new and empty. The foreign keys to public.tenants take
-- SHARE ROW EXCLUSIVE on it until COMMIT, without a scan. lock_timeout is 5s.
--
-- Recovery. The file is one transaction, and it is not written to run twice: a
-- second run stops at its first CREATE TABLE (42P07). If it failed or the connection was
-- lost before COMMIT, nothing was applied: run it again. This file has committed
-- when this read-only check returns true:
-- Check begins
--   SELECT to_regclass('private.file_kinds') IS NOT NULL
--      AND to_regclass('private.stored_files') IS NOT NULL
--      AND to_regclass('private.file_holds') IS NOT NULL
--      AND to_regclass('private.file_removals') IS NOT NULL
--      AND to_regprocedure('public.due_file_cleanup(integer)') IS NOT NULL
--      AND to_regprocedure('public.record_checked_file(uuid,text,bigint,text,text)') IS NOT NULL
--      AND to_regprocedure('public.discard_file(uuid,text)') IS NOT NULL
--      AND to_regprocedure('public.claim_file_removal(uuid)') IS NOT NULL
--      AND to_regprocedure('public.finish_file_removal(uuid,integer,text)') IS NOT NULL
--      AND EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'private-files' AND public IS FALSE);
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version, 20270357354000.
--
-- Grants: docs/security/function-execute-grants/al-2437-private-file-store.md.
-- Guard reach: tests/unit/acceptance/issue-2250/guard-reach/al-2437-private-file-store.json.
--
-- Down: rollback_20270357354000_al2437_private_file_store.sql, after the
-- application that uses the store is rolled back. It refuses while a kept file
-- exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.file_kinds (
  kind TEXT PRIMARY KEY,
  bucket TEXT NOT NULL,
  add_by TEXT[] NOT NULL,
  read_by TEXT[] NOT NULL,
  hold_by TEXT[] NOT NULL,
  retention_class TEXT NOT NULL,
  max_bytes BIGINT NOT NULL,
  content_types TEXT[] NOT NULL,
  CONSTRAINT file_kinds_kind_check CHECK (kind ~ '^[a-z][a-z0-9_]{1,62}$'),
  CONSTRAINT file_kinds_retention_class_check
    CHECK (retention_class ~ '^[a-z][a-z0-9_]{1,62}$'),
  CONSTRAINT file_kinds_bucket_check CHECK (bucket = 'private-files'),
  CONSTRAINT file_kinds_max_bytes_check
    CHECK (max_bytes BETWEEN 1 AND 15728640),
  CONSTRAINT file_kinds_content_types_check
    CHECK (pg_catalog.cardinality(content_types) > 0)
);

COMMENT ON TABLE private.file_kinds IS
  'Who may add, read and hold each kind of private file, and what it may contain. Mirrors packages/api/src/files/kinds.ts (AL-2437).';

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
  object_generation TEXT,
  retention_class TEXT NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  upload_ends_at TIMESTAMPTZ NOT NULL
    DEFAULT (pg_catalog.now() + INTERVAL '3 hours'),
  ready_at TIMESTAMPTZ,
  CONSTRAINT stored_files_tenant_kind_id_key UNIQUE (tenant_id, kind, id),
  CONSTRAINT stored_files_status_check CHECK (
    (sha256 IS NULL) = (status = 'uploading')
    AND (object_generation IS NULL) = (status = 'uploading')
    AND (ready_at IS NOT NULL) = (status = 'ready')
    AND status IN ('uploading', 'checked', 'ready')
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

COMMENT ON COLUMN private.stored_files.status IS
  'uploading, then checked (size and type checked against the bytes, not scanned for harmful content), then ready (kept).';
COMMENT ON COLUMN private.stored_files.object_generation IS
  'Which upload of the object was checked. keep_file refuses when the object is another one by then.';
COMMENT ON COLUMN private.stored_files.retention_class IS
  'The name of the retention class of the kind when the upload started. It names no period: Core has no disposal rule yet.';

CREATE INDEX stored_files_unfinished_idx
  ON private.stored_files (upload_ends_at, id)
  WHERE status <> 'ready';

ALTER TABLE private.stored_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.stored_files FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.stored_files
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, DELETE ON TABLE private.stored_files TO tenant_guard;
GRANT INSERT (
  tenant_id, kind, bucket, file_name, content_type, byte_size, retention_class,
  created_by
) ON TABLE private.stored_files TO tenant_guard;
GRANT UPDATE (status, sha256, object_generation, ready_at)
  ON TABLE private.stored_files TO tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON private.stored_files
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TABLE private.file_holds (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  kind TEXT NOT NULL,
  file_id UUID NOT NULL,
  reason TEXT NOT NULL,
  placed_by UUID NOT NULL,
  placed_by_assignment_id UUID NOT NULL,
  placed_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  released_by UUID,
  released_by_assignment_id UUID,
  released_at TIMESTAMPTZ,
  release_reason TEXT,
  CONSTRAINT file_holds_file_fk FOREIGN KEY (tenant_id, kind, file_id)
    REFERENCES private.stored_files (tenant_id, kind, id) ON DELETE RESTRICT,
  CONSTRAINT file_holds_reason_check CHECK (
    pg_catalog.char_length(reason) BETWEEN 1 AND 500
    AND reason ~ '[^[:space:]]'
  ),
  CONSTRAINT file_holds_release_check CHECK (
    pg_catalog.num_nonnulls(
      released_by, released_by_assignment_id, released_at, release_reason
    ) IN (0, 4)
  ),
  CONSTRAINT file_holds_release_reason_check CHECK (
    release_reason IS NULL
    OR (
      pg_catalog.char_length(release_reason) BETWEEN 1 AND 500
      AND release_reason ~ '[^[:space:]]'
    )
  )
);

COMMENT ON TABLE private.file_holds IS
  'One row for each hold on a kept file, with its own release. A hold gives nobody the right to read (AL-2437).';

CREATE INDEX file_holds_file_idx
  ON private.file_holds (tenant_id, kind, file_id);

ALTER TABLE private.file_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.file_holds FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.file_holds
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON TABLE private.file_holds TO tenant_guard;
GRANT INSERT (
  tenant_id, kind, file_id, reason, placed_by, placed_by_assignment_id
) ON TABLE private.file_holds TO tenant_guard;
GRANT UPDATE (
  released_by, released_by_assignment_id, released_at, release_reason
)
  ON TABLE private.file_holds TO tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON private.file_holds
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TABLE private.file_removals (
  file_id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  created_by UUID NOT NULL,
  bucket TEXT NOT NULL,
  object_key TEXT NOT NULL
    GENERATED ALWAYS AS (tenant_id::TEXT || '/' || file_id::TEXT) STORED,
  upload_ends_at TIMESTAMPTZ NOT NULL,
  queued_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  next_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  attempt INTEGER NOT NULL DEFAULT 0,
  lease_until TIMESTAMPTZ,
  problem TEXT,
  CONSTRAINT file_removals_attempt_check CHECK (attempt >= 0),
  CONSTRAINT file_removals_problem_check
    CHECK (problem IS NULL OR problem ~ '^[a-z0-9_]{1,64}$')
);

CREATE INDEX file_removals_next_idx
  ON private.file_removals (next_at, file_id);

ALTER TABLE private.file_removals ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.file_removals FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.file_removals
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, DELETE ON TABLE private.file_removals TO tenant_guard;
GRANT INSERT (file_id, tenant_id, created_by, bucket, upload_ends_at)
  ON TABLE private.file_removals TO tenant_guard;
GRANT UPDATE (next_at, attempt, lease_until, problem)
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
      OLD.content_type, OLD.byte_size, OLD.retention_class, OLD.created_by,
      OLD.created_at, OLD.upload_ends_at)
     IS NOT DISTINCT FROM
     (NEW.id, NEW.tenant_id, NEW.kind, NEW.bucket, NEW.file_name,
      NEW.content_type, NEW.byte_size, NEW.retention_class, NEW.created_by,
      NEW.created_at, NEW.upload_ends_at)
     AND (
       (OLD.status = 'uploading' AND NEW.status = 'checked')
       OR (
         OLD.status = 'checked'
         AND NEW.status = 'ready'
         AND NEW.sha256 = OLD.sha256
         AND NEW.object_generation = OLD.object_generation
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
ALTER TABLE private.stored_files
  ENABLE ALWAYS TRIGGER stored_file_is_written_once;

CREATE FUNCTION private.stored_file_is_kept()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.status <> 'ready' THEN
    RETURN OLD;
  END IF;

  RAISE EXCEPTION 'no_disposal_rule' USING ERRCODE = '55000';
END;
$$;

ALTER FUNCTION private.stored_file_is_kept() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.stored_file_is_kept()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER stored_file_is_kept
  BEFORE DELETE ON private.stored_files
  FOR EACH ROW
  EXECUTE FUNCTION private.stored_file_is_kept();
ALTER TABLE private.stored_files
  ENABLE ALWAYS TRIGGER stored_file_is_kept;

CREATE TRIGGER stored_files_no_truncate
  BEFORE TRUNCATE ON private.stored_files
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.stored_file_is_kept();
ALTER TABLE private.stored_files
  ENABLE ALWAYS TRIGGER stored_files_no_truncate;

CREATE FUNCTION private.file_hold_is_released_once()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.released_at IS NULL
     AND NEW.released_at IS NOT NULL
     AND (OLD.id, OLD.tenant_id, OLD.kind, OLD.file_id, OLD.reason,
          OLD.placed_by, OLD.placed_by_assignment_id, OLD.placed_at)
         IS NOT DISTINCT FROM
         (NEW.id, NEW.tenant_id, NEW.kind, NEW.file_id, NEW.reason,
          NEW.placed_by, NEW.placed_by_assignment_id, NEW.placed_at) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'A hold is placed once and released once'
    USING ERRCODE = '55000';
END;
$$;

ALTER FUNCTION private.file_hold_is_released_once() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.file_hold_is_released_once()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER file_hold_is_released_once
  BEFORE UPDATE OR DELETE ON private.file_holds
  FOR EACH ROW
  EXECUTE FUNCTION private.file_hold_is_released_once();
ALTER TABLE private.file_holds
  ENABLE ALWAYS TRIGGER file_hold_is_released_once;

CREATE TRIGGER file_holds_no_truncate
  BEFORE TRUNCATE ON private.file_holds
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.file_hold_is_released_once();
ALTER TABLE private.file_holds
  ENABLE ALWAYS TRIGGER file_holds_no_truncate;

CREATE FUNCTION private.queue_stored_file_removal()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO private.file_removals (
    file_id, tenant_id, created_by, bucket, upload_ends_at
  )
  VALUES (
    OLD.id, OLD.tenant_id, OLD.created_by, OLD.bucket, OLD.upload_ends_at
  );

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
ALTER TABLE private.stored_files
  ENABLE ALWAYS TRIGGER queue_stored_file_removal;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'private-files',
  'private-files',
  FALSE,
  15728640,
  ARRAY['application/pdf', 'image/jpeg', 'image/png', 'text/csv']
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
    FROM private.file_removals AS r;

ALTER VIEW tenant_guard.file_cleanup_anchors OWNER TO postgres;
REVOKE ALL ON tenant_guard.file_cleanup_anchors
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON tenant_guard.file_cleanup_anchors TO service_role;

CREATE FUNCTION private.stored_object_generation(
  p_tenant_id UUID,
  p_file_id UUID
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.string_agg(
           o.id::TEXT || ':'
             || COALESCE(pg_catalog.to_jsonb(o) ->> 'version', o.updated_at::TEXT, ''),
           ',' ORDER BY o.id
         )
    FROM private.stored_files AS f
    JOIN storage.objects AS o
      ON o.bucket_id = f.bucket
     AND o.name = f.object_key
   WHERE f.tenant_id = p_tenant_id
     AND f.id = p_file_id;
$$;

ALTER FUNCTION private.stored_object_generation(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.stored_object_generation(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.stored_object_generation(UUID, UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.file_right(
  p_ctx tenant_guard.command_context,
  p_kind TEXT,
  p_action TEXT
)
RETURNS TEXT
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT held.capability
    FROM private.file_kinds AS k
    JOIN pg_catalog.unnest(
           authz.assignment_capabilities(p_ctx.assignment_id)
         ) AS held(capability)
      ON held.capability = ANY (
           CASE p_action
             WHEN 'add' THEN k.add_by
             WHEN 'read' THEN k.read_by
             WHEN 'hold' THEN k.hold_by
           END
         )
   WHERE k.kind = p_kind
   ORDER BY held.capability
   LIMIT 1;
$$;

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
  v_right TEXT := tenant_guard.file_right(p_ctx, p_kind, p_action);
BEGIN
  IF v_right IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: the caller may not % this kind of file', p_action
      USING ERRCODE = '42501';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(p_ctx, v_right);

  SELECT k.* INTO v_kind FROM private.file_kinds AS k WHERE k.kind = p_kind;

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
  v_unfinished INTEGER;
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

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'al2437_unfinished_uploads:' || p_ctx.tenant_id::TEXT || ':'
        || p_ctx.actor_id::TEXT,
      0
    )
  );

  SELECT pg_catalog.count(*)::INTEGER
    INTO v_unfinished
    FROM (
      SELECT f.id
        FROM private.stored_files AS f
       WHERE f.tenant_id = p_ctx.tenant_id
         AND f.created_by = p_ctx.actor_id
         AND f.status <> 'ready'
         AND f.upload_ends_at > pg_catalog.clock_timestamp()
      UNION ALL
      SELECT r.file_id
        FROM private.file_removals AS r
       WHERE r.tenant_id = p_ctx.tenant_id
         AND r.created_by = p_ctx.actor_id
         AND r.upload_ends_at > pg_catalog.clock_timestamp()
    ) AS unfinished;

  IF v_unfinished >= 20 THEN
    RAISE EXCEPTION 'too_many_unfinished_uploads' USING ERRCODE = '55000';
  END IF;

  INSERT INTO private.stored_files (
    tenant_id, kind, bucket, file_name, content_type, byte_size,
    retention_class, created_by
  )
  VALUES (
    p_ctx.tenant_id, v_kind.kind, v_kind.bucket, p_file_name, p_content_type,
    p_byte_size, v_kind.retention_class, p_ctx.actor_id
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

  IF v_file.status NOT IN ('uploading', 'checked') THEN
    RETURN pg_catalog.jsonb_build_object('status', v_file.status);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'file_id', v_file.id,
    'bucket', v_file.bucket,
    'object_key', v_file.object_key,
    'content_type', v_file.content_type,
    'byte_size', v_file.byte_size,
    'status', v_file.status,
    'sha256', v_file.sha256,
    'object_generation',
      private.stored_object_generation(v_file.tenant_id, v_file.id)
  );
END;
$$;

CREATE FUNCTION tenant_guard.keep_file(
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
     AND f.created_by = p_ctx.actor_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'File not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_file.status <> 'checked'
     OR v_file.upload_ends_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'file_not_checked' USING ERRCODE = '55000';
  END IF;

  IF private.stored_object_generation(v_file.tenant_id, v_file.id)
     IS DISTINCT FROM v_file.object_generation THEN
    RAISE EXCEPTION 'file_changed' USING ERRCODE = '55000';
  END IF;

  UPDATE private.stored_files AS f
     SET status = 'ready',
         ready_at = pg_catalog.clock_timestamp()
   WHERE f.tenant_id = p_ctx.tenant_id
     AND f.id = p_file_id;

  RETURN pg_catalog.jsonb_build_object(
    'content_type', v_file.content_type,
    'byte_size', v_file.byte_size,
    'sha256', v_file.sha256
  );
END;
$$;

CREATE FUNCTION tenant_guard.record_file_opening(
  p_ctx tenant_guard.command_context,
  p_kind TEXT,
  p_file_id UUID,
  p_purpose TEXT,
  p_refusal TEXT
)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF (p_purpose ~ '^[a-z][a-z0-9_]{1,62}$') IS NOT TRUE
     OR p_refusal !~ '^[a-z][a-z0-9_]{1,62}$' THEN
    RAISE EXCEPTION 'An opening is recorded with a purpose and a refusal code'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details, created_at
  )
  VALUES (
    p_ctx.tenant_id,
    p_ctx.actor_id,
    CASE WHEN p_refusal IS NULL
      THEN 'private_file.opening_allowed'
      ELSE 'private_file.opening_refused'
    END,
    'private_file',
    p_file_id::TEXT,
    pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'kind', p_kind,
      'purpose', p_purpose,
      'refusal', p_refusal,
      'assignment_id', p_ctx.assignment_id
    )),
    pg_catalog.clock_timestamp()
  );
END;
$$;

CREATE FUNCTION tenant_guard.open_file(
  p_ctx tenant_guard.command_context,
  p_kind TEXT,
  p_file_id UUID,
  p_purpose TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_file private.stored_files%ROWTYPE;
  v_refusal TEXT;
BEGIN
  IF tenant_guard.file_right(p_ctx, p_kind, 'read') IS NULL THEN
    v_refusal := 'not_permitted';
  ELSE
    SELECT f.*
      INTO v_file
      FROM private.stored_files AS f
     WHERE f.tenant_id = p_ctx.tenant_id
       AND f.kind = p_kind
       AND f.id = p_file_id
       AND f.status = 'ready';

    IF NOT FOUND THEN
      v_refusal := 'not_found';
    END IF;
  END IF;

  PERFORM tenant_guard.record_file_opening(
    p_ctx, p_kind, p_file_id, p_purpose, v_refusal
  );

  IF v_refusal IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('opened', FALSE, 'refusal', v_refusal);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'opened', TRUE,
    'file_id', v_file.id,
    'bucket', v_file.bucket,
    'object_key', v_file.object_key,
    'file_name', v_file.file_name,
    'content_type', v_file.content_type,
    'byte_size', v_file.byte_size,
    'sha256', v_file.sha256
  );
END;
$$;

CREATE FUNCTION tenant_guard.hold_file(
  p_ctx tenant_guard.command_context,
  p_kind TEXT,
  p_file_id UUID,
  p_reason TEXT
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_hold_id UUID;
BEGIN
  PERFORM tenant_guard.require_file_right(p_ctx, p_kind, 'hold');

  IF (
    pg_catalog.char_length(p_reason) BETWEEN 1 AND 500
    AND p_reason ~ '[^[:space:]]'
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'hold_reason_not_allowed' USING ERRCODE = '22023';
  END IF;

  INSERT INTO private.file_holds (
    tenant_id, kind, file_id, reason, placed_by, placed_by_assignment_id
  )
  SELECT f.tenant_id, f.kind, f.id, p_reason, p_ctx.actor_id, p_ctx.assignment_id
    FROM private.stored_files AS f
   WHERE f.tenant_id = p_ctx.tenant_id
     AND f.kind = p_kind
     AND f.id = p_file_id
     AND f.status = 'ready'
  RETURNING id INTO v_hold_id;

  IF v_hold_id IS NULL THEN
    RAISE EXCEPTION 'File not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_hold_id;
END;
$$;

CREATE FUNCTION tenant_guard.release_file_hold(
  p_ctx tenant_guard.command_context,
  p_kind TEXT,
  p_hold_id UUID,
  p_reason TEXT
)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.require_file_right(p_ctx, p_kind, 'hold');

  IF (
    pg_catalog.char_length(p_reason) BETWEEN 1 AND 500
    AND p_reason ~ '[^[:space:]]'
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'hold_reason_not_allowed' USING ERRCODE = '22023';
  END IF;

  UPDATE private.file_holds AS h
     SET released_by = p_ctx.actor_id,
         released_by_assignment_id = p_ctx.assignment_id,
         released_at = pg_catalog.clock_timestamp(),
         release_reason = p_reason
   WHERE h.tenant_id = p_ctx.tenant_id
     AND h.kind = p_kind
     AND h.id = p_hold_id
     AND h.released_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hold not found' USING ERRCODE = 'P0002';
  END IF;
END;
$$;

ALTER FUNCTION tenant_guard.file_right(tenant_guard.command_context, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION tenant_guard.require_file_right(tenant_guard.command_context, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION tenant_guard.start_file(tenant_guard.command_context, TEXT, TEXT, TEXT, BIGINT) OWNER TO postgres;
ALTER FUNCTION tenant_guard.pending_file(tenant_guard.command_context, TEXT, UUID) OWNER TO postgres;
ALTER FUNCTION tenant_guard.keep_file(tenant_guard.command_context, TEXT, UUID) OWNER TO postgres;
ALTER FUNCTION tenant_guard.record_file_opening(tenant_guard.command_context, TEXT, UUID, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION tenant_guard.open_file(tenant_guard.command_context, TEXT, UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION tenant_guard.hold_file(tenant_guard.command_context, TEXT, UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION tenant_guard.release_file_hold(tenant_guard.command_context, TEXT, UUID, TEXT) OWNER TO postgres;

REVOKE ALL ON FUNCTION tenant_guard.file_right(tenant_guard.command_context, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.require_file_right(tenant_guard.command_context, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.start_file(tenant_guard.command_context, TEXT, TEXT, TEXT, BIGINT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.pending_file(tenant_guard.command_context, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.keep_file(tenant_guard.command_context, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.record_file_opening(tenant_guard.command_context, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.open_file(tenant_guard.command_context, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.hold_file(tenant_guard.command_context, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.release_file_hold(tenant_guard.command_context, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

GRANT EXECUTE ON FUNCTION tenant_guard.file_right(tenant_guard.command_context, TEXT, TEXT) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.require_file_right(tenant_guard.command_context, TEXT, TEXT) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.start_file(tenant_guard.command_context, TEXT, TEXT, TEXT, BIGINT) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.pending_file(tenant_guard.command_context, TEXT, UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.keep_file(tenant_guard.command_context, TEXT, UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.record_file_opening(tenant_guard.command_context, TEXT, UUID, TEXT, TEXT) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.open_file(tenant_guard.command_context, TEXT, UUID, TEXT) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.hold_file(tenant_guard.command_context, TEXT, UUID, TEXT) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.release_file_hold(tenant_guard.command_context, TEXT, UUID, TEXT) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.record_checked_file(
  p_tenant_id UUID,
  p_file_id UUID,
  p_content_type TEXT,
  p_byte_size BIGINT,
  p_sha256 TEXT,
  p_object_generation TEXT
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

  IF (
    private.stored_object_generation(v_file.tenant_id, v_file.id)
      = p_object_generation
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'file_changed' USING ERRCODE = '55000';
  END IF;

  IF v_file.status = 'uploading' THEN
    UPDATE private.stored_files AS f
       SET status = 'checked',
           sha256 = p_sha256,
           object_generation = p_object_generation
     WHERE f.tenant_id = p_tenant_id
       AND f.id = p_file_id;
  ELSIF (v_file.sha256, v_file.object_generation)
        IS DISTINCT FROM (p_sha256, p_object_generation) THEN
    RAISE EXCEPTION 'A stored file is written once' USING ERRCODE = '55000';
  END IF;

  RETURN pg_catalog.jsonb_build_object('checked', TRUE);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.record_checked_file(UUID, UUID, TEXT, BIGINT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.record_checked_file(UUID, UUID, TEXT, BIGINT, TEXT, TEXT) TO service_role;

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
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'This removal attempt has ended' USING ERRCODE = '55000';
  END IF;

  IF p_problem IS NULL
     AND v_removal.upload_ends_at + INTERVAL '1 day' <= v_now THEN
    DELETE FROM private.file_removals AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.file_id = p_file_id;

    RETURN pg_catalog.jsonb_build_object('done', TRUE);
  END IF;

  UPDATE private.file_removals AS r
     SET lease_until = NULL,
         problem = p_problem,
         next_at = CASE
           WHEN p_problem IS NULL AND r.upload_ends_at > v_now
             THEN r.upload_ends_at
           WHEN p_problem IS NULL THEN r.upload_ends_at + INTERVAL '1 day'
           ELSE v_now + LEAST(
             INTERVAL '5 minutes' * pg_catalog.power(2, LEAST(p_attempt, 10)),
             INTERVAL '1 day'
           )
         END
   WHERE r.tenant_id = p_tenant_id
     AND r.file_id = p_file_id;

  RETURN pg_catalog.jsonb_build_object('done', FALSE);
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
  p_sha256 TEXT,
  p_object_generation TEXT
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
    v_tenant_id, p_file_id, p_content_type, p_byte_size, p_sha256,
    p_object_generation
  );
END;
$$;

ALTER FUNCTION public.record_checked_file(UUID, TEXT, BIGINT, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_checked_file(UUID, TEXT, BIGINT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.record_checked_file(UUID, TEXT, BIGINT, TEXT, TEXT) TO service_role;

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

REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.audit_logs FROM service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
