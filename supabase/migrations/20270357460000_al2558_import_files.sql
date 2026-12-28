-- EXPAND-EXCEPTION: The REVOKE statements clear the default grants of the table and the functions this file creates. The seven replacements below keep their signatures, owners and grants. issue=AL-2558
-- LOCK-REVIEWED: issue=AL-2558 The new table is empty and its keys scan no row.
-- AL-2558 (P30-E02). Phase 30: the File step of an import.
--
-- 1. public.imports_migration_uploads: one row for each file that somebody starts to send. The
--    row is the upload session and, once the last byte is in, the custody reference of the file.
--    Its ID is the ID of the file in custody. It holds the size, the digest and the generation
--    that custody gave the file, the File safety verdict, the import profile the file was
--    accepted under, and what the background read found.
-- 2. Six commands and two reads for staff (imports.commit), and four entries for the worker
--    that reads the file, each with its public wrapper.
--
-- 3. Replace private.imports_deletion_rule_version and tenant_guard.sweep_sources,
--    list_sweep_artifacts, sweep_artifact_size, delete_sweep_piece, standing_legal_holds and
--    import_stored_files from AL-2555. Version 2 returns all classes to report-only mode.
--    Only the sweep may delete. Until custody confirms removal it must fail closed.
--
-- The background read is the only read of the whole file before the check. It judges the columns
-- for each row that may name them, and header_reads keeps one answer for each such row. A row
-- without an answer was not judged; that never means that nothing was found. Only
-- read_data_import_header gives an answer out, one row at a time, because the page asks for the
-- file again and again. The answers of a very wide file take tens of megabytes. Every other
-- answer names its columns, so that nothing unpacks them. The worker saves just the counts
-- in header_counts as well, for the summary when the page polls. public.finish_import_file_read sets
-- its own statement_timeout, which PostgREST applies to the request in place of the 8 s it has
-- otherwise.
--
-- The bytes of a file never change. A new file is a new row with a new ID. A part is taken only
-- while the session receives. When it ends, the size, the digest and the generation are fixed,
-- and the worker and every later read refuse a file that has others.
--
-- The state goes forward only: receiving, then waiting for the File safety check, then clean,
-- refused or infected. A session that is given up is cancelled. The read is not a state: it can
-- be asked for again with another separator, and each request has its own read_revision.
--
-- A session belongs to the retention class unfinished_upload from its first moment, and
-- started_at is its clock. A finished file belongs to import_file.
--
-- The row outlives its import. It is the only place that says which bytes custody still holds,
-- so the sweep of a draft (AL-2555) empties import_id and deletes no upload. The guard then takes
-- away what came out of the file. A trigger of the import does the same when the import takes
-- another file and when it is confirmed. An upload that was still being sent then ends too, and
-- its name goes.
--
-- A finished upload becomes the file of the import through tenant_guard.record_data_import_file,
-- in the same transaction as the request that has the file read. That function decides whether
-- the import changed after the upload began, and then nothing here changes either.
--
-- A file name, a sample of the text and a digest are private. No client role can read the table.
-- The request holds identifiers only. The name leaves this table when the import takes it over.
--
-- The read acts for the person who asked for it. The command stores the assignment of that
-- person's own token context, and no argument names one. Every worker entry proves it again
-- with tenant_guard.prove_live_assignment (AL-2259), in the transaction that reads or writes.
-- If it is lost, the entry stores authority_lost as the reason and does nothing else. A
-- colleague who asks for the read again does so under their own assignment.
--
-- Lock order: the dispatch request, the chunk lease, the organization, the assignment, the
-- import, the upload. A human command locks the last four in the same order.
--
-- Locks of this file: the foreign keys take SHARE ROW EXCLUSIVE on public.tenants and
-- public.imports_migration_imports until COMMIT. Each lock waits at most five seconds. The field
-- policy insert takes ROW EXCLUSIVE.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing. This file has
-- committed when this read-only check is true:
--   SELECT to_regclass('public.imports_migration_uploads') IS NOT NULL;
-- Down: rollback_20270357460000_al2558_import_files.sql, only while no upload is recorded. After
-- the first one, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE public.imports_migration_uploads (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  id uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  import_id uuid,
  origin_import_id uuid NOT NULL,
  operation_id uuid NOT NULL CHECK (operation_id <> '00000000-0000-0000-0000-000000000000'),
  import_revision integer NOT NULL CHECK (import_revision > 0),
  started_by uuid NOT NULL CHECK (started_by <> '00000000-0000-0000-0000-000000000000'),
  started_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  state text NOT NULL DEFAULT 'receiving'
    CHECK (state IN ('receiving', 'cancelled', 'waiting', 'clean', 'refused', 'infected')),
  file_name text CHECK (pg_catalog.char_length(file_name) BETWEEN 1 AND 1000),
  file_type text NOT NULL CHECK (file_type IN ('csv', 'tsv', 'txt')),
  file_bytes bigint NOT NULL CHECK (file_bytes >= 0),
  received_bytes bigint NOT NULL DEFAULT 0,
  profile_id text NOT NULL CHECK (profile_id <> ''),
  profile_version text NOT NULL CHECK (profile_version <> ''),
  file_sha256 text CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  generation text CHECK (pg_catalog.char_length(generation) BETWEEN 1 AND 200),
  finished_at timestamptz,
  read_revision integer CHECK (read_revision > 0),
  read_operation_id uuid,
  read_for uuid CHECK (read_for <> '00000000-0000-0000-0000-000000000000'),
  read_actor_id uuid CHECK (read_actor_id <> '00000000-0000-0000-0000-000000000000'),
  read_assignment_id uuid CHECK (read_assignment_id <> '00000000-0000-0000-0000-000000000000'),
  read_stopped text CHECK (read_stopped ~ '^[a-z][a-z0-9_]{0,79}$'),
  separator text CHECK (separator IN (',', ';', E'\t')),
  text_encoding text CHECK (text_encoding IN ('utf-8', 'utf-16le', 'utf-16be', 'windows-1252')),
  encoding_confirmed boolean NOT NULL DEFAULT false,
  row_count integer CHECK (row_count >= 0),
  column_ends jsonb CHECK (pg_catalog.jsonb_typeof(column_ends) = 'array'),
  samples jsonb CHECK (pg_catalog.jsonb_typeof(samples) = 'array' AND pg_catalog.jsonb_array_length(samples) <= 5),
  header_counts jsonb CHECK (pg_catalog.jsonb_typeof(header_counts) = 'object'),
  header_reads jsonb CHECK (pg_catalog.jsonb_typeof(header_reads) = 'array' AND pg_catalog.jsonb_array_length(header_reads) <= 10),
  retention_class public.imports_migration_retention_class NOT NULL,
  PRIMARY KEY (tenant_id, environment, id),
  CONSTRAINT imports_migration_uploads_operation_key UNIQUE (tenant_id, environment, operation_id),
  CONSTRAINT imports_migration_uploads_import_fkey
    FOREIGN KEY (tenant_id, environment, import_id)
    REFERENCES public.imports_migration_imports (tenant_id, environment, id) ON DELETE SET NULL (import_id),
  CONSTRAINT imports_migration_uploads_received_check
    CHECK (received_bytes BETWEEN 0 AND file_bytes
           AND (state IN ('receiving', 'cancelled') OR received_bytes = file_bytes)),
  CONSTRAINT imports_migration_uploads_name_check
    CHECK ((file_name IS NOT NULL) = (state = 'receiving')),
  CONSTRAINT imports_migration_uploads_finished_check
    CHECK (pg_catalog.num_nonnulls(file_sha256, generation, finished_at, read_revision, read_for, read_actor_id,
                                   read_assignment_id)
           = CASE WHEN state IN ('receiving', 'cancelled') THEN 0 ELSE 7 END),
  CONSTRAINT imports_migration_uploads_read_check
    CHECK (pg_catalog.num_nonnulls(row_count, column_ends) IN (0, 2)
           AND (row_count IS NULL
                OR (state = 'clean' AND read_stopped IS NULL AND separator IS NOT NULL AND text_encoding IS NOT NULL))
           AND (samples IS NULL OR (row_count IS NOT NULL AND NOT encoding_confirmed))
           AND (header_reads IS NULL OR row_count IS NOT NULL)
           AND (read_stopped IS NULL OR state IN ('waiting', 'clean'))),
  CONSTRAINT imports_migration_uploads_without_import_check
    CHECK (import_id IS NOT NULL
           OR (state <> 'receiving' AND file_name IS NULL AND samples IS NULL AND header_reads IS NULL)),
  CONSTRAINT imports_migration_uploads_retention_check
    CHECK (retention_class::text
           = CASE WHEN state IN ('receiving', 'cancelled') THEN 'unfinished_upload' ELSE 'import_file' END)
);

CREATE INDEX imports_migration_uploads_import_idx
  ON public.imports_migration_uploads (tenant_id, environment, import_id);

COMMENT ON TABLE public.imports_migration_uploads IS
  'Each file that is sent for an import: its upload, its File safety verdict and what was read (AL-2558). tenant_guard grants: SELECT, INSERT, UPDATE on public.imports_migration_uploads';
ALTER TABLE public.imports_migration_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_uploads FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_uploads
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.imports_migration_uploads TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_uploads
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE FUNCTION private.guard_imports_migration_upload()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.origin_import_id IS DISTINCT FROM NEW.import_id OR NEW.import_id IS NULL
       OR NEW.state <> 'receiving' OR NEW.received_bytes <> 0 THEN
      RAISE EXCEPTION 'imports_migration_upload_starts_empty' USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  -- The import was deleted. An upload that was still being sent has nowhere to go.
  IF NEW.import_id IS NULL THEN
    NEW.samples := NULL;
    NEW.header_reads := NULL;

    IF NEW.state = 'receiving' THEN
      NEW.state := 'cancelled';
      NEW.file_name := NULL;
    END IF;
  END IF;

  IF NEW.header_reads IS NULL THEN
    NEW.header_counts := NULL;
  END IF;

  IF (NEW.tenant_id, NEW.environment, NEW.id, NEW.origin_import_id, NEW.operation_id, NEW.import_revision,
      NEW.started_by, NEW.started_at, NEW.file_type, NEW.file_bytes, NEW.profile_id, NEW.profile_version)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.environment, OLD.id, OLD.origin_import_id, OLD.operation_id, OLD.import_revision,
      OLD.started_by, OLD.started_at, OLD.file_type, OLD.file_bytes, OLD.profile_id, OLD.profile_version)
     OR (NEW.import_id IS NOT NULL AND NEW.import_id IS DISTINCT FROM OLD.import_id)
     OR NEW.received_bytes < OLD.received_bytes
     OR NEW.read_revision < OLD.read_revision
     OR (NEW.read_revision = OLD.read_revision
         AND (NEW.read_for, NEW.read_actor_id, NEW.read_assignment_id)
             IS DISTINCT FROM (OLD.read_for, OLD.read_actor_id, OLD.read_assignment_id))
     OR (OLD.encoding_confirmed AND NOT NEW.encoding_confirmed)
     OR (OLD.state <> 'receiving'
         AND (NEW.received_bytes, NEW.file_sha256, NEW.generation, NEW.finished_at)
             IS DISTINCT FROM (OLD.received_bytes, OLD.file_sha256, OLD.generation, OLD.finished_at)) THEN
    RAISE EXCEPTION 'imports_migration_upload_is_fixed' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.guard_imports_migration_upload() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_imports_migration_upload()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER imports_migration_uploads_guard
  BEFORE INSERT OR UPDATE ON public.imports_migration_uploads
  FOR EACH ROW EXECUTE FUNCTION private.guard_imports_migration_upload();
ALTER TABLE public.imports_migration_uploads
  ENABLE ALWAYS TRIGGER imports_migration_uploads_guard;
CREATE TRIGGER imports_migration_uploads_forward_only
  AFTER UPDATE ON public.imports_migration_uploads
  FOR EACH ROW
  WHEN (OLD.state IS DISTINCT FROM NEW.state)
  EXECUTE FUNCTION private.imports_migration_forward_only(
    'state',
    '{"states": ["receiving", "cancelled", "waiting", "clean", "refused", "infected"], "forward": ["receiving>cancelled", "receiving>waiting", "waiting>clean", "waiting>refused", "waiting>infected"], "terminal": ["cancelled", "clean", "refused", "infected"]}');
ALTER TABLE public.imports_migration_uploads
  ENABLE ALWAYS TRIGGER imports_migration_uploads_forward_only;
CREATE TRIGGER imports_migration_uploads_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_uploads
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_uploads
  ENABLE ALWAYS TRIGGER imports_migration_uploads_no_truncate;

CREATE FUNCTION private.forget_imports_migration_file_content()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.imports_migration_uploads AS u
     SET samples = NULL,
         header_reads = NULL,
         state = CASE u.state WHEN 'receiving' THEN 'cancelled' ELSE u.state END,
         file_name = CASE u.state WHEN 'receiving' THEN NULL ELSE u.file_name END
   WHERE u.tenant_id = NEW.tenant_id
     AND u.environment = NEW.environment
     AND u.import_id = NEW.id
     AND (NEW.confirmed_at IS NOT NULL OR u.id IS DISTINCT FROM NEW.file_id)
     AND (u.state = 'receiving' OR pg_catalog.num_nonnulls(u.samples, u.header_reads) > 0);

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.forget_imports_migration_file_content() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.forget_imports_migration_file_content()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER imports_migration_imports_forget_file_content
  AFTER UPDATE ON public.imports_migration_imports
  FOR EACH ROW
  WHEN (NEW.file_id IS DISTINCT FROM OLD.file_id OR (OLD.confirmed_at IS NULL AND NEW.confirmed_at IS NOT NULL))
  EXECUTE FUNCTION private.forget_imports_migration_file_content();
ALTER TABLE public.imports_migration_imports
  ENABLE ALWAYS TRIGGER imports_migration_imports_forget_file_content;

-- One column name has one category in the manifest, and site_domains.state and
-- media_assets.generation are public. No surface shows these columns; the manifest adds their
-- semantic category, internal.
INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'imports_migration_uploads', field_key, surface, false, false, false,
       (CASE field_key WHEN 'state' THEN 'public'
                       WHEN 'generation' THEN 'public'
                       WHEN 'file_name' THEN 'contact'
                       WHEN 'samples' THEN 'contact'
                       WHEN 'header_reads' THEN 'contact'
                       ELSE 'internal' END)::public.field_sensitivity_category
  FROM pg_catalog.unnest(ARRAY[
    'tenant_id', 'environment', 'id', 'import_id', 'origin_import_id', 'operation_id', 'import_revision', 'started_by', 'started_at',
    'state', 'file_name', 'file_type', 'file_bytes', 'received_bytes', 'profile_id', 'profile_version',
    'file_sha256', 'generation', 'finished_at', 'read_revision', 'read_operation_id', 'read_for', 'read_actor_id',
    'read_assignment_id', 'read_stopped', 'separator', 'text_encoding', 'encoding_confirmed', 'row_count', 'column_ends', 'samples', 'header_counts', 'header_reads',
    'retention_class'
  ]) AS field (field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

-- What a caller may know about an upload. The findings below each row that may name the columns
-- can take many megabytes, so they are left out here and read by one function only.
CREATE FUNCTION tenant_guard.describe_import_upload(
  p_tenant_id uuid,
  p_upload_id uuid
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.to_jsonb(described)
    FROM (
    SELECT u.tenant_id, u.environment, u.id, u.import_id, u.operation_id,
           u.import_revision, u.started_by, u.started_at, u.state, u.file_name,
           u.file_type, u.file_bytes, u.received_bytes, u.profile_id, u.profile_version,
           u.file_sha256, u.generation, u.finished_at, u.read_revision, u.read_operation_id,
           u.read_for, u.read_actor_id, u.read_assignment_id, u.read_stopped, u.separator,
           u.text_encoding, u.encoding_confirmed, u.row_count, u.column_ends, u.samples,
           u.retention_class
      FROM public.imports_migration_uploads AS u
     WHERE u.tenant_id = p_tenant_id
       AND u.environment = private.imports_environment()
       AND u.id = p_upload_id
  ) AS described;
$$;

ALTER FUNCTION tenant_guard.describe_import_upload(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.describe_import_upload(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.describe_import_upload(uuid, uuid) TO tenant_guard;

CREATE FUNCTION tenant_guard.hold_import_upload(
  p_tenant_id uuid,
  p_import_id uuid,
  p_upload_id uuid,
  p_started_by uuid,
  OUT outcome text,
  OUT import public.imports_migration_imports,
  OUT upload public.imports_migration_uploads
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_on boolean;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT i.*
    INTO import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    outcome := 'not_found';
    RETURN;
  END IF;

  SELECT s.is_on
    INTO v_on
    FROM public.imports_migration_switch_changes AS s
   WHERE s.tenant_id = import.tenant_id
     AND s.environment = import.environment
     AND s.target = import.kind
   ORDER BY s.revision DESC
   LIMIT 1;

  IF v_on IS NOT TRUE THEN
    outcome := 'not_switched_on';
    RETURN;
  END IF;

  IF p_upload_id IS NOT NULL THEN
    SELECT u.*
      INTO upload
      FROM public.imports_migration_uploads AS u
     WHERE u.tenant_id = import.tenant_id
       AND u.environment = import.environment
       AND u.import_id = import.id
       AND u.id = p_upload_id
       AND (p_started_by IS NULL OR u.started_by = p_started_by)
       FOR UPDATE OF u;

    IF NOT FOUND THEN
      outcome := 'not_found';
      RETURN;
    END IF;

    -- A returned row unpacks every value in it, and no caller needs the findings.
    upload.header_reads := NULL;
  END IF;

  outcome := 'held';
END;
$$;

ALTER FUNCTION tenant_guard.hold_import_upload(uuid, uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.hold_import_upload(uuid, uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.hold_import_upload(uuid, uuid, uuid, uuid) TO tenant_guard;

CREATE FUNCTION tenant_guard.hold_import_file(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_needs_lease boolean,
  OUT outcome text,
  OUT upload public.imports_migration_uploads
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_actor_id uuid;
  v_assignment_id uuid;
  v_proved boolean;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT r.*
    INTO v_request
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id
     FOR NO KEY UPDATE OF r;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: the dispatch request is not in the entered tenant'
      USING ERRCODE = '42501';
  END IF;

  IF (v_request.workflow_name = 'workflows/chunk.requested'
      AND v_request.subject_type = 'import_file'
      AND v_request.subject_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE THEN
    outcome := 'not_found';
    RETURN;
  END IF;

  IF p_needs_lease IS NOT FALSE THEN
    SELECT l.*
      INTO v_lease
      FROM public.workflow_chunk_leases AS l
     WHERE l.tenant_id = p_tenant_id
       AND l.subject_type = v_request.subject_type
       AND l.subject_id = v_request.subject_id
       AND l.plan_revision = (v_request.context ->> 'planRevision')::integer
       AND l.chunk_key = (v_request.context ->> 'chunk')::integer
       FOR UPDATE OF l;

    -- A pre-claim stop (NULL) may not supersede an active attempt. A post-claim
    -- stop or finish (true) must own that attempt. Reads and verdicts pass false.
    IF p_needs_lease IS NULL THEN
      IF v_lease.status = 'leased' AND v_lease.lease_expires_at > pg_catalog.clock_timestamp() THEN
        outcome := 'replaced';
        RETURN;
      END IF;
    ELSIF (v_lease.dispatch_request_id = p_dispatch_request_id
        AND v_lease.fencing_token = p_fencing_token
        AND v_lease.status = 'leased'
        AND v_lease.lease_expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN
      RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
    END IF;
  END IF;

  -- A human command locks the organization and the assignment before the import, so this does too.
  SELECT u.read_actor_id, u.read_assignment_id
    INTO v_actor_id, v_assignment_id
    FROM public.imports_migration_uploads AS u
   WHERE u.tenant_id = p_tenant_id
     AND u.environment = private.imports_environment()
     AND u.id = v_request.subject_id::uuid;

  v_proved := tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'imports.commit');

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
    JOIN public.imports_migration_uploads AS u
      ON u.tenant_id = i.tenant_id
     AND u.environment = i.environment
     AND u.import_id = i.id
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND u.id = v_request.subject_id::uuid
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    outcome := 'not_found';
    RETURN;
  END IF;

  SELECT u.*
    INTO STRICT upload
    FROM public.imports_migration_uploads AS u
   WHERE u.tenant_id = v_import.tenant_id
     AND u.environment = v_import.environment
     AND u.id = v_request.subject_id::uuid
     FOR UPDATE OF u;

  -- A returned row unpacks every value in it, and no caller needs the findings.
  upload.header_reads := NULL;

  outcome := CASE
    WHEN (v_import.file_id = upload.id
          AND v_import.confirmed_at IS NULL
          AND upload.read_revision = (v_request.context ->> 'planRevision')::integer
          AND upload.read_for::text = v_request.context ->> 'actorId'
          AND upload.row_count IS NULL
          AND upload.read_stopped IS NULL) IS TRUE THEN 'held'
    ELSE 'replaced'
  END;

  IF outcome = 'held' AND v_proved IS NOT TRUE THEN
    outcome := 'authority_lost';

    UPDATE public.imports_migration_uploads AS u
       SET read_stopped = outcome
     WHERE u.tenant_id = upload.tenant_id
       AND u.environment = upload.environment
       AND u.id = upload.id
       AND u.state IN ('waiting', 'clean');
  END IF;
END;
$$;

ALTER FUNCTION tenant_guard.hold_import_file(uuid, uuid, bigint, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.hold_import_file(uuid, uuid, bigint, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.hold_import_file(uuid, uuid, bigint, boolean) TO tenant_guard;

CREATE FUNCTION tenant_guard.import_file_read_open(
  p_tenant_id uuid,
  p_upload_id uuid,
  p_read_revision integer
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.idempotency_key = 'workflow-chunk/import_file/' || p_upload_id::text || '/'
                               || p_read_revision::text || '/1'
       AND (r.status IN ('pending', 'processing')
            OR (r.status = 'failed' AND r.dispatch_attempts < 10)
            OR (r.status = 'dispatched' AND r.lease_expires_at IS NOT NULL)));
$$;

ALTER FUNCTION tenant_guard.import_file_read_open(uuid, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_file_read_open(uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_file_read_open(uuid, uuid, integer) TO tenant_guard;

CREATE FUNCTION tenant_guard.pending_import_file_read(
  p_tenant_id uuid,
  p_upload_id uuid,
  p_read_revision integer
)
RETURNS uuid
LANGUAGE sql
STABLE
STRICT
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT r.id
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.idempotency_key = 'workflow-chunk/import_file/' || p_upload_id::text || '/'
                             || p_read_revision::text || '/1'
     AND r.status = 'pending';
$$;

ALTER FUNCTION tenant_guard.pending_import_file_read(uuid, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.pending_import_file_read(uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.pending_import_file_read(uuid, uuid, integer) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.start_data_import_upload(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_file_name text,
  p_file_type text,
  p_file_bytes bigint,
  p_profile_id text,
  p_profile_version text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  v_held := tenant_guard.hold_import_upload(v_ctx.tenant_id, p_import_id, NULL, NULL);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;

  SELECT u.*
    INTO v_upload
    FROM public.imports_migration_uploads AS u
   WHERE u.tenant_id = v_import.tenant_id
     AND u.environment = v_import.environment
     AND u.operation_id = p_operation_id;

  IF FOUND THEN
    IF v_upload.import_id IS DISTINCT FROM v_import.id OR v_upload.started_by <> v_ctx.actor_id
       OR (v_upload.file_type, v_upload.file_bytes) IS DISTINCT FROM (p_file_type, p_file_bytes) THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import), 'upload', tenant_guard.describe_import_upload(v_upload.tenant_id, v_upload.id),
      'request_id', CASE WHEN v_import.file_id = v_upload.id THEN
        tenant_guard.pending_import_file_read(v_upload.tenant_id, v_upload.id, v_upload.read_revision) END);
  END IF;

  IF EXISTS (
    SELECT FROM public.imports_migration_import_steps AS s
     WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
       AND s.operation_id = p_operation_id
  ) THEN
    RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
  END IF;

  IF v_import.revision IS DISTINCT FROM p_expected_revision
     OR v_import.confirmed_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  INSERT INTO public.imports_migration_uploads (
    tenant_id, environment, import_id, origin_import_id, operation_id, import_revision, started_by, file_name, file_type,
    file_bytes, profile_id, profile_version, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.id, p_operation_id, v_import.revision, v_ctx.actor_id,
    p_file_name, p_file_type, p_file_bytes, p_profile_id, p_profile_version, 'unfinished_upload'
  )
  RETURNING * INTO v_upload;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import), 'upload', tenant_guard.describe_import_upload(v_upload.tenant_id, v_upload.id),
    'request_id', NULL);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.start_data_import_upload(uuid, uuid, uuid, integer, text, text, bigint, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.start_data_import_upload(uuid, uuid, uuid, integer, text, text, bigint, text, text) TO authenticated;

CREATE FUNCTION tenant_guard.record_data_import_upload_part(
  p_tenant_id uuid,
  p_import_id uuid,
  p_upload_id uuid,
  p_from_byte bigint,
  p_received_bytes bigint
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  v_held := tenant_guard.hold_import_upload(v_ctx.tenant_id, p_import_id, p_upload_id, v_ctx.actor_id);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_upload := v_held.upload;

  IF v_upload.state = 'cancelled'
     OR (v_upload.state = 'receiving' AND v_upload.import_revision IS DISTINCT FROM v_import.revision) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF v_upload.state = 'receiving'
     AND v_upload.received_bytes = p_from_byte
     AND p_received_bytes > p_from_byte THEN
    UPDATE public.imports_migration_uploads AS u
       SET received_bytes = p_received_bytes
     WHERE u.tenant_id = v_upload.tenant_id
       AND u.environment = v_upload.environment
       AND u.id = v_upload.id
    RETURNING u.* INTO v_upload;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import), 'upload', tenant_guard.describe_import_upload(v_upload.tenant_id, v_upload.id),
      'request_id', CASE WHEN v_import.file_id = v_upload.id THEN
        tenant_guard.pending_import_file_read(v_upload.tenant_id, v_upload.id, v_upload.read_revision) END);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.record_data_import_upload_part(uuid, uuid, uuid, bigint, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_data_import_upload_part(uuid, uuid, uuid, bigint, bigint) TO authenticated;

CREATE FUNCTION tenant_guard.finish_data_import_upload(
  p_tenant_id uuid,
  p_import_id uuid,
  p_upload_id uuid,
  p_file_sha256 text,
  p_generation text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_upload public.imports_migration_uploads%ROWTYPE;
  v_saved jsonb;
  v_person_id uuid;
  v_request_id uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  v_held := tenant_guard.hold_import_upload(v_ctx.tenant_id, p_import_id, p_upload_id, v_ctx.actor_id);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_upload := v_held.upload;

  IF v_upload.state = 'cancelled' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF v_upload.state <> 'receiving' THEN
    IF (v_upload.file_sha256, v_upload.generation) IS DISTINCT FROM (p_file_sha256, p_generation) THEN
      RAISE EXCEPTION 'imports: the bytes of a file never change' USING ERRCODE = '22023';
    END IF;

    v_request_id := tenant_guard.pending_import_file_read(
      v_upload.tenant_id, v_upload.id, v_upload.read_revision);

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import), 'upload', tenant_guard.describe_import_upload(v_upload.tenant_id, v_upload.id),
      'request_id', v_request_id);
  END IF;

  v_person_id := private.caller_profile_id();

  IF v_person_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no profile' USING ERRCODE = '42501';
  END IF;

  v_saved := tenant_guard.record_data_import_file(
    v_upload.tenant_id, v_upload.operation_id, v_upload.import_id, v_upload.import_revision, v_upload.id,
    v_upload.file_name, v_upload.file_type, v_upload.file_bytes);

  IF v_saved ->> 'outcome' <> 'recorded' THEN
    RETURN v_saved;
  END IF;

  UPDATE public.imports_migration_uploads AS u
     SET state = 'waiting',
         file_name = NULL,
         file_sha256 = p_file_sha256,
         generation = p_generation,
         finished_at = pg_catalog.clock_timestamp(),
         read_revision = 1,
         read_for = v_person_id,
         read_actor_id = v_ctx.actor_id,
         read_assignment_id = v_ctx.assignment_id,
         retention_class = 'import_file'
   WHERE u.tenant_id = v_upload.tenant_id
     AND u.environment = v_upload.environment
     AND u.id = v_upload.id
  RETURNING u.* INTO v_upload;

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  )
  VALUES (
    v_upload.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import_file', v_upload.id::text,
    'workflow-chunk/import_file/' || v_upload.id::text || '/' || v_upload.read_revision::text || '/1',
    pg_catalog.jsonb_build_object('planRevision', v_upload.read_revision, 'chunk', 1, 'actorId', v_person_id)
  )
  RETURNING id INTO v_request_id;

  RETURN v_saved || pg_catalog.jsonb_build_object(
    'upload', tenant_guard.describe_import_upload(v_upload.tenant_id, v_upload.id), 'request_id', v_request_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.finish_data_import_upload(uuid, uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.finish_data_import_upload(uuid, uuid, uuid, text, text) TO authenticated;

CREATE FUNCTION tenant_guard.cancel_data_import_upload(
  p_tenant_id uuid,
  p_import_id uuid,
  p_upload_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  v_held := tenant_guard.hold_import_upload(v_ctx.tenant_id, p_import_id, p_upload_id, v_ctx.actor_id);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_upload := v_held.upload;

  IF v_upload.state NOT IN ('receiving', 'cancelled') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  UPDATE public.imports_migration_uploads AS u
     SET state = 'cancelled',
         file_name = NULL
   WHERE u.tenant_id = v_upload.tenant_id
     AND u.environment = v_upload.environment
     AND u.id = v_upload.id
  RETURNING u.* INTO v_upload;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import), 'upload', tenant_guard.describe_import_upload(v_upload.tenant_id, v_upload.id));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.cancel_data_import_upload(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.cancel_data_import_upload(uuid, uuid, uuid) TO authenticated;

CREATE FUNCTION tenant_guard.read_data_import_file(
  p_tenant_id uuid,
  p_import_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT u.*
    INTO v_upload
    FROM public.imports_migration_uploads AS u
   WHERE u.tenant_id = v_import.tenant_id
     AND u.environment = v_import.environment
     AND u.import_id = v_import.id
     AND u.id = v_import.file_id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'import_revision', v_import.revision,
    'file_id', v_import.file_id,
    'header_counts', COALESCE(v_upload.header_counts, '{}'::jsonb),
    'file', tenant_guard.describe_import_upload(v_import.tenant_id, v_import.file_id),
    'reading', tenant_guard.import_file_read_open(v_upload.tenant_id, v_upload.id, v_upload.read_revision));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_data_import_file(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_data_import_file(uuid, uuid) TO authenticated;

CREATE FUNCTION tenant_guard.read_data_import_header(
  p_tenant_id uuid,
  p_import_id uuid,
  p_upload_id uuid,
  p_read_revision integer,
  p_header_row integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  SELECT u.*
    INTO v_upload
    FROM public.imports_migration_uploads AS u
    JOIN public.imports_migration_imports AS i
      ON i.tenant_id = u.tenant_id
     AND i.environment = u.environment
     AND i.id = u.import_id
     AND i.file_id = u.id
   WHERE u.tenant_id = v_ctx.tenant_id
     AND u.environment = private.imports_environment()
     AND u.import_id = p_import_id
     AND u.id = p_upload_id
     AND u.read_revision = p_read_revision
     AND u.row_count IS NOT NULL;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_upload.tenant_id,
    'judged', v_upload.header_reads IS NOT NULL,
    'header', (
      SELECT h.answer
        FROM pg_catalog.jsonb_array_elements(v_upload.header_reads) AS h (answer)
       WHERE h.answer ->> 'row' = p_header_row::text
       LIMIT 1));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_data_import_header(uuid, uuid, uuid, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_data_import_header(uuid, uuid, uuid, integer, integer) TO authenticated;

CREATE FUNCTION tenant_guard.request_data_import_file_read(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_upload_id uuid,
  p_read_revision integer,
  p_separator text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_upload public.imports_migration_uploads%ROWTYPE;
  v_person_id uuid;
  v_request_id uuid;
  v_saved jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  v_held := tenant_guard.hold_import_upload(v_ctx.tenant_id, p_import_id, p_upload_id, NULL);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_upload := v_held.upload;

  IF v_upload.read_operation_id = p_operation_id THEN
    v_request_id := tenant_guard.pending_import_file_read(
      v_upload.tenant_id, v_upload.id, v_upload.read_revision);

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import), 'upload', tenant_guard.describe_import_upload(v_upload.tenant_id, v_upload.id),
      'request_id', v_request_id);
  END IF;

  IF v_import.revision IS DISTINCT FROM p_expected_revision
     OR v_import.file_id IS DISTINCT FROM v_upload.id OR v_import.confirmed_at IS NOT NULL
     OR v_upload.read_revision IS DISTINCT FROM p_read_revision
     OR v_upload.state NOT IN ('waiting', 'clean') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  v_person_id := private.caller_profile_id();

  IF v_person_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no profile' USING ERRCODE = '42501';
  END IF;

  v_saved := pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import));

  -- Another separator gives other columns and other rows, so the import forgets both as it does for a new file.
  -- The same separator gives the same rows of the same bytes, so both stay.
  IF p_separator IS NOT NULL AND p_separator IS DISTINCT FROM v_upload.separator THEN
    v_saved := tenant_guard.record_data_import_file(
      v_import.tenant_id, p_operation_id, v_import.id, v_import.revision, v_upload.id,
      v_import.file_name, v_import.file_type, v_import.file_bytes);

    IF v_saved ->> 'outcome' <> 'recorded' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;
  END IF;

  UPDATE public.imports_migration_uploads AS u
     SET read_revision = u.read_revision + 1,
         read_operation_id = p_operation_id,
         read_for = v_person_id,
         read_actor_id = v_ctx.actor_id,
         read_assignment_id = v_ctx.assignment_id,
         separator = coalesce(p_separator, u.separator),
         read_stopped = NULL,
         text_encoding = CASE WHEN u.encoding_confirmed THEN u.text_encoding END,
         row_count = NULL,
         column_ends = NULL,
         samples = NULL,
         header_reads = NULL
   WHERE u.tenant_id = v_upload.tenant_id
     AND u.environment = v_upload.environment
     AND u.id = v_upload.id
  RETURNING u.* INTO v_upload;

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  )
  VALUES (
    v_upload.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import_file', v_upload.id::text,
    'workflow-chunk/import_file/' || v_upload.id::text || '/' || v_upload.read_revision::text || '/1',
    pg_catalog.jsonb_build_object('planRevision', v_upload.read_revision, 'chunk', 1, 'actorId', v_person_id)
  )
  RETURNING id INTO v_request_id;

  RETURN v_saved || pg_catalog.jsonb_build_object(
    'upload', tenant_guard.describe_import_upload(v_upload.tenant_id, v_upload.id), 'request_id', v_request_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, integer, text) TO authenticated;

CREATE FUNCTION tenant_guard.confirm_data_import_file_encoding(
  p_tenant_id uuid,
  p_import_id uuid,
  p_upload_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  v_held := tenant_guard.hold_import_upload(v_ctx.tenant_id, p_import_id, p_upload_id, NULL);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_upload := v_held.upload;

  -- No expected revision: the answer is about the letters of exactly this file, whose bytes never change. The file
  -- is compared with the import's file under the import's lock, and another separator changes no letter.
  IF v_import.file_id IS DISTINCT FROM v_upload.id OR v_import.confirmed_at IS NOT NULL
     OR v_upload.row_count IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  UPDATE public.imports_migration_uploads AS u
     SET encoding_confirmed = true,
         samples = NULL
   WHERE u.tenant_id = v_upload.tenant_id
     AND u.environment = v_upload.environment
     AND u.id = v_upload.id
  RETURNING u.* INTO v_upload;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import), 'upload', tenant_guard.describe_import_upload(v_upload.tenant_id, v_upload.id));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.confirm_data_import_file_encoding(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.confirm_data_import_file_encoding(uuid, uuid, uuid) TO authenticated;

CREATE FUNCTION tenant_guard.read_import_file_job(
  p_tenant_id uuid,
  p_dispatch_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_file(p_tenant_id, p_dispatch_request_id, NULL, false);

  IF v_held.outcome = 'not_found' THEN
    v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, NULL, false);
    v_import := v_held.import;

    SELECT u.*
      INTO v_upload
      FROM public.imports_migration_uploads AS u
     WHERE u.tenant_id = v_import.tenant_id
       AND u.environment = v_import.environment
       AND u.import_id = v_import.id
       AND u.id = v_import.file_id;
  ELSE
    v_upload := v_held.upload;
  END IF;

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', CASE WHEN v_upload.id IS NULL THEN 'not_found' ELSE 'found' END,
    'tenant_id', p_tenant_id,
    'acting_profile_id', v_upload.read_for,
    'file', tenant_guard.describe_import_upload(p_tenant_id, v_upload.id));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_import_file_job(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_import_file_job(uuid, uuid) TO service_role;

CREATE FUNCTION tenant_guard.record_import_file_verdict(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_verdict text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_file(p_tenant_id, p_dispatch_request_id, NULL, false);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_upload := v_held.upload;

  IF v_upload.state = 'waiting' THEN
    UPDATE public.imports_migration_uploads AS u
       SET state = p_verdict
     WHERE u.tenant_id = v_upload.tenant_id
       AND u.environment = v_upload.environment
       AND u.id = v_upload.id
    RETURNING u.* INTO v_upload;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'tenant_id', v_upload.tenant_id, 'state', v_upload.state);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.record_import_file_verdict(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_import_file_verdict(uuid, uuid, text) TO service_role;

CREATE FUNCTION tenant_guard.finish_import_file_read(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_separator text,
  p_text_encoding text,
  p_row_count integer,
  p_column_ends jsonb,
  p_samples jsonb,
  p_header_reads jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_file(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_upload := v_held.upload;

  UPDATE public.imports_migration_uploads AS u
     SET separator = p_separator,
         text_encoding = p_text_encoding,
         encoding_confirmed = u.encoding_confirmed OR p_text_encoding <> 'windows-1252' OR p_samples IS NULL,
         row_count = p_row_count,
         column_ends = p_column_ends,
         samples = CASE WHEN u.encoding_confirmed OR p_text_encoding <> 'windows-1252' THEN NULL ELSE p_samples END,
         header_counts = (
           SELECT pg_catalog.jsonb_object_agg(h.answer ->> 'row', h.answer -> 'rowCount')
             FROM pg_catalog.jsonb_array_elements(p_header_reads) AS h (answer)
            WHERE h.answer ? 'rowCount' AND h.answer ? 'row'
         ),
         header_reads = p_header_reads,
         read_stopped = NULL
   WHERE u.tenant_id = v_upload.tenant_id
     AND u.environment = v_upload.environment
     AND u.id = v_upload.id;

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'tenant_id', v_upload.tenant_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.finish_import_file_read(uuid, uuid, bigint, text, text, integer, jsonb, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.finish_import_file_read(uuid, uuid, bigint, text, text, integer, jsonb, jsonb, jsonb) TO service_role;

CREATE FUNCTION tenant_guard.stop_import_file_read(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_code text,
  p_fencing_token bigint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_file(p_tenant_id, p_dispatch_request_id, p_fencing_token,
      CASE WHEN p_fencing_token IS NOT NULL THEN true END);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_upload := v_held.upload;

  IF v_upload.row_count IS NULL THEN
    UPDATE public.imports_migration_uploads AS u
       SET read_stopped = p_code
     WHERE u.tenant_id = v_upload.tenant_id
       AND u.environment = v_upload.environment
       AND u.id = v_upload.id
       AND u.state IN ('waiting', 'clean');
  END IF;

  RETURN pg_catalog.jsonb_build_object('outcome', 'stopped', 'tenant_id', v_upload.tenant_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.stop_import_file_read(uuid, uuid, text, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.stop_import_file_read(uuid, uuid, text, bigint) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.start_data_import_upload(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_file_name text,
  p_file_type text,
  p_file_bytes bigint,
  p_profile_id text,
  p_profile_version text
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.start_data_import_upload(p_tenant_id, p_operation_id, p_import_id, p_expected_revision, p_file_name, p_file_type, p_file_bytes, p_profile_id, p_profile_version);
$$;

ALTER FUNCTION public.start_data_import_upload(uuid, uuid, uuid, integer, text, text, bigint, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_data_import_upload(uuid, uuid, uuid, integer, text, text, bigint, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_data_import_upload(uuid, uuid, uuid, integer, text, text, bigint, text, text) TO authenticated;

CREATE FUNCTION public.record_data_import_upload_part(
  p_tenant_id uuid,
  p_import_id uuid,
  p_upload_id uuid,
  p_from_byte bigint,
  p_received_bytes bigint
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.record_data_import_upload_part(p_tenant_id, p_import_id, p_upload_id, p_from_byte, p_received_bytes);
$$;

ALTER FUNCTION public.record_data_import_upload_part(uuid, uuid, uuid, bigint, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_data_import_upload_part(uuid, uuid, uuid, bigint, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_data_import_upload_part(uuid, uuid, uuid, bigint, bigint) TO authenticated;

CREATE FUNCTION public.finish_data_import_upload(
  p_tenant_id uuid,
  p_import_id uuid,
  p_upload_id uuid,
  p_file_sha256 text,
  p_generation text
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.finish_data_import_upload(p_tenant_id, p_import_id, p_upload_id, p_file_sha256, p_generation);
$$;

ALTER FUNCTION public.finish_data_import_upload(uuid, uuid, uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.finish_data_import_upload(uuid, uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finish_data_import_upload(uuid, uuid, uuid, text, text) TO authenticated;

CREATE FUNCTION public.cancel_data_import_upload(
  p_tenant_id uuid,
  p_import_id uuid,
  p_upload_id uuid
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.cancel_data_import_upload(p_tenant_id, p_import_id, p_upload_id);
$$;

ALTER FUNCTION public.cancel_data_import_upload(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.cancel_data_import_upload(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_data_import_upload(uuid, uuid, uuid) TO authenticated;

CREATE FUNCTION public.read_data_import_file(
  p_tenant_id uuid,
  p_import_id uuid
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_data_import_file(p_tenant_id, p_import_id);
$$;

ALTER FUNCTION public.read_data_import_file(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_data_import_file(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_data_import_file(uuid, uuid) TO authenticated;

CREATE FUNCTION public.read_data_import_header(
  p_tenant_id uuid,
  p_import_id uuid,
  p_upload_id uuid,
  p_read_revision integer,
  p_header_row integer
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_data_import_header(p_tenant_id, p_import_id, p_upload_id, p_read_revision, p_header_row);
$$;

ALTER FUNCTION public.read_data_import_header(uuid, uuid, uuid, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_data_import_header(uuid, uuid, uuid, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_data_import_header(uuid, uuid, uuid, integer, integer) TO authenticated;

CREATE FUNCTION public.request_data_import_file_read(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_upload_id uuid,
  p_read_revision integer,
  p_separator text
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.request_data_import_file_read(p_tenant_id, p_operation_id, p_import_id, p_expected_revision, p_upload_id, p_read_revision, p_separator);
$$;

ALTER FUNCTION public.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, integer, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, integer, text) TO authenticated;

CREATE FUNCTION public.confirm_data_import_file_encoding(
  p_tenant_id uuid,
  p_import_id uuid,
  p_upload_id uuid
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.confirm_data_import_file_encoding(p_tenant_id, p_import_id, p_upload_id);
$$;

ALTER FUNCTION public.confirm_data_import_file_encoding(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.confirm_data_import_file_encoding(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_data_import_file_encoding(uuid, uuid, uuid) TO authenticated;

CREATE FUNCTION public.read_import_file_job(
  p_dispatch_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.read_import_file_job(v_tenant, p_dispatch_request_id);
END;
$$;

ALTER FUNCTION public.read_import_file_job(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_import_file_job(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_import_file_job(uuid) TO service_role;

CREATE FUNCTION public.record_import_file_verdict(
  p_dispatch_request_id uuid,
  p_verdict text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.record_import_file_verdict(v_tenant, p_dispatch_request_id, p_verdict);
END;
$$;

ALTER FUNCTION public.record_import_file_verdict(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_import_file_verdict(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_import_file_verdict(uuid, text) TO service_role;

CREATE FUNCTION public.finish_import_file_read(
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_separator text,
  p_text_encoding text,
  p_row_count integer,
  p_column_ends jsonb,
  p_samples jsonb,
  p_header_reads jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
SET statement_timeout = '60s'
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.finish_import_file_read(v_tenant, p_dispatch_request_id, p_fencing_token, p_separator, p_text_encoding, p_row_count, p_column_ends, p_samples, p_header_reads);
END;
$$;

ALTER FUNCTION public.finish_import_file_read(uuid, bigint, text, text, integer, jsonb, jsonb, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.finish_import_file_read(uuid, bigint, text, text, integer, jsonb, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finish_import_file_read(uuid, bigint, text, text, integer, jsonb, jsonb, jsonb) TO service_role;

CREATE FUNCTION public.stop_import_file_read(
  p_dispatch_request_id uuid,
  p_code text,
  p_fencing_token bigint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.stop_import_file_read(v_tenant, p_dispatch_request_id, p_code, p_fencing_token);
END;
$$;

ALTER FUNCTION public.stop_import_file_read(uuid, text, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stop_import_file_read(uuid, text, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.stop_import_file_read(uuid, text, bigint) TO service_role;

-- The import source owns the draft clock and the reasons for keeping staging.
-- Only attached, sealed files need its answer. A detached file cannot name a live draft.
CREATE FUNCTION tenant_guard.list_upload_artifacts(
  p_tenant_id uuid,
  p_after uuid,
  p_limit integer,
  p_only uuid
)
RETURNS TABLE (artifact_id uuid, artifact_class public.imports_migration_retention_class, needed_classes text[], due_at timestamptz, kept_because text)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT u.id, u.retention_class,
         CASE WHEN u.retention_class = 'unfinished_upload' THEN ARRAY['unfinished_upload']
              WHEN a.artifact_class = 'import_draft' THEN a.needed_classes || ARRAY['import_file']
              ELSE ARRAY['import_file'] END,
         CASE WHEN u.retention_class = 'unfinished_upload' THEN
                private.imports_deletion_date('unfinished_upload', pg_catalog.jsonb_build_object('started_at', u.started_at))
              WHEN u.import_id IS NULL THEN
                private.imports_deletion_date('import_draft', pg_catalog.jsonb_build_object('changed_at', u.finished_at))
              WHEN i.confirmed_at IS NULL THEN a.due_at
              ELSE private.imports_deletion_date('import_file', pg_catalog.jsonb_build_object('committed_at', i.finished_at))
         END,
         a.kept_because
    FROM (
      SELECT x.id, x.tenant_id, x.environment, x.import_id, x.started_at, x.finished_at, x.retention_class
        FROM public.imports_migration_uploads AS x
       WHERE x.tenant_id = p_tenant_id AND x.environment = private.imports_environment()
         AND (p_only IS NULL OR x.id = p_only)
         AND (p_after IS NULL OR x.id > p_after)
       ORDER BY x.id
       LIMIT p_limit
    ) AS u
    LEFT JOIN public.imports_migration_imports AS i
      ON u.retention_class = 'import_file' AND i.tenant_id = u.tenant_id
     AND i.environment = u.environment AND i.id = u.import_id
    LEFT JOIN LATERAL (
      SELECT r.artifact_class, r.due_at, r.needed_classes, r.kept_because
        FROM tenant_guard.list_sweep_artifacts(p_tenant_id, 'imports', NULL, 1, i.id) AS r
       WHERE i.id IS NOT NULL
    ) AS a ON true
   ORDER BY u.id;
$$;

ALTER FUNCTION tenant_guard.list_upload_artifacts(uuid, uuid, integer, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.list_upload_artifacts(uuid, uuid, integer, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.list_upload_artifacts(uuid, uuid, integer, uuid) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
RETURNS integer
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT 2;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.sweep_sources()
RETURNS TABLE (source text, place integer, cadence text, classes public.imports_migration_retention_class[], tables text[])
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  VALUES (
    'imports', 1, 'daily',
    ARRAY['import_draft', 'run_staging']::public.imports_migration_retention_class[],
    ARRAY['imports_migration_held_rows', 'imports_migration_plan_decisions', 'imports_migration_staged_rows',
          'imports_migration_plan_revisions', 'imports_migration_mapping_versions', 'imports_migration_imports']),
  ('uploads', 2, 'daily',
    ARRAY['unfinished_upload', 'import_file']::public.imports_migration_retention_class[],
    ARRAY['imports_migration_uploads']);
$$;

CREATE FUNCTION tenant_guard.import_draft_file_in_use(
  p_tenant_id uuid,
  p_import_id uuid,
  p_file_id uuid
)
RETURNS boolean
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM public.imports_migration_uploads AS u
     WHERE u.tenant_id = p_tenant_id
       AND u.environment = private.imports_environment()
       AND u.import_id = p_import_id
       AND ((u.state = 'receiving' AND u.started_at + interval '24 hours' > pg_catalog.clock_timestamp())
            OR (u.id = p_file_id AND u.state IN ('waiting', 'clean')
                AND u.row_count IS NULL AND u.read_stopped IS NULL
                AND tenant_guard.import_file_read_open(u.tenant_id, u.id, u.read_revision))));
$$;

ALTER FUNCTION tenant_guard.import_draft_file_in_use(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_draft_file_in_use(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_draft_file_in_use(uuid, uuid, uuid) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.list_sweep_artifacts(
  p_tenant_id uuid,
  p_source text,
  p_after uuid,
  p_limit integer,
  p_only uuid
)
RETURNS TABLE (artifact_id uuid, artifact_class public.imports_migration_retention_class, needed_classes text[], due_at timestamptz, kept_because text)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_closed timestamptz := private.imports_tenant_closed_at(p_tenant_id);
BEGIN
  IF p_source = 'uploads' THEN
    RETURN QUERY SELECT * FROM tenant_guard.list_upload_artifacts(p_tenant_id, p_after, p_limit, p_only);
    RETURN;
  END IF;

  IF p_source <> 'imports' THEN
    RAISE EXCEPTION 'imports: the source is not known' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT i.id,
         k.artifact_class,
         CASE WHEN k.artifact_class = 'import_draft' AND s.staged THEN ARRAY['import_draft', 'run_staging']
              ELSE ARRAY[k.artifact_class::text] END,
         CASE k.artifact_class
           WHEN 'import_draft' THEN private.imports_deletion_date('import_draft', pg_catalog.jsonb_build_object(
             'changed_at', GREATEST(i.created_at, i.checking_started_at, (
               SELECT pg_catalog.max(h.recorded_at)
                 FROM public.imports_migration_import_steps AS h
                WHERE h.tenant_id = i.tenant_id
                  AND h.environment = i.environment
                  AND h.import_id = i.id))))
           WHEN 'run_staging' THEN private.imports_deletion_date('run_staging', pg_catalog.jsonb_build_object(
             'committed_at', i.finished_at, 'final_run', false, 'tenant_closed_at', v_closed))
         END,
         CASE
           WHEN k.artifact_class = 'import_draft'
                AND tenant_guard.import_draft_file_in_use(i.tenant_id, i.id, i.file_id) THEN 'in_use'
           WHEN k.artifact_class = 'import_draft'
                AND i.checking_revision IS NOT NULL AND i.checking_stopped IS NULL
                AND EXISTS (
                  SELECT FROM public.workflow_dispatch_requests AS r
                   WHERE r.tenant_id = i.tenant_id
                     AND r.subject_type = 'import_plan'
                     AND r.subject_id = i.id::text
                     AND r.context ->> 'planRevision' = i.checking_revision::text
                     AND (r.status IN ('pending', 'processing', 'failed')
                          OR (r.status = 'dispatched' AND r.lease_expires_at IS NOT NULL))) THEN 'in_use'
           WHEN k.artifact_class = 'run_staging'
                AND (i.status IN ('done', 'needs_attention')
                     AND i.written_count + i.not_written_count = i.new_count) IS NOT TRUE THEN 'in_use'
           WHEN k.artifact_class = 'run_staging' AND EXISTS (
             SELECT FROM public.imports_migration_held_rows AS h
              WHERE h.tenant_id = i.tenant_id
                AND h.environment = i.environment
                AND h.import_id = i.id
                AND h.plan_revision = i.plan_revision
                AND h.state = 'held') THEN 'waiting_for_review'
         END
    FROM public.imports_migration_imports AS i
   CROSS JOIN LATERAL (
     SELECT EXISTS (
       SELECT FROM public.imports_migration_mapping_versions AS m
        WHERE m.tenant_id = i.tenant_id
          AND m.environment = i.environment
          AND m.import_id = i.id) AS staged) AS s
   CROSS JOIN LATERAL (
     SELECT (CASE WHEN i.confirmed_at IS NULL THEN 'import_draft'
                  WHEN s.staged THEN 'run_staging'
             END)::public.imports_migration_retention_class AS artifact_class) AS k
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND (p_only IS NULL OR i.id = p_only)
     AND (p_after IS NULL OR i.id > p_after)
   ORDER BY i.id
   LIMIT p_limit;
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.sweep_artifact_size(
  p_tenant_id uuid,
  p_source text,
  p_artifact_id uuid
)
RETURNS bigint
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_environment text := private.imports_environment();
BEGIN
  IF p_source = 'uploads' THEN
    RETURN (SELECT u.received_bytes FROM public.imports_migration_uploads AS u
             WHERE u.tenant_id = p_tenant_id AND u.environment = v_environment AND u.id = p_artifact_id);
  END IF;

  IF p_source <> 'imports' THEN
    RAISE EXCEPTION 'imports: the source is not known' USING ERRCODE = '22023';
  END IF;

  RETURN coalesce((
    SELECT pg_catalog.sum(z.bytes)
      FROM (
        SELECT pg_catalog.pg_column_size(t.*) AS bytes FROM public.imports_migration_held_rows AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_plan_decisions AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_staged_rows AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_plan_revisions AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_mapping_versions AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_imports AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.id = p_artifact_id
           AND t.confirmed_at IS NULL
      ) AS z), 0)::bigint;
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.delete_sweep_piece(
  p_tenant_id uuid,
  p_source text,
  p_artifact_id uuid,
  p_limit integer
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_environment text := private.imports_environment();
  v_left integer := p_limit;
  v_gone integer;
BEGIN
  IF p_source = 'uploads' THEN
    RAISE EXCEPTION 'imports: custody has not confirmed that the file is gone' USING ERRCODE = '55000';
  END IF;

  IF p_source <> 'imports' OR (p_limit > 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a known source and a piece size are required' USING ERRCODE = '22023';
  END IF;

  UPDATE public.imports_migration_imports AS i
     SET mapping_version = NULL,
         plan_revision = NULL,
         row_count = NULL,
         new_count = NULL,
         needs_fixing_count = NULL,
         checking_revision = NULL,
         checking_operation_id = NULL,
         checking_profile_id = NULL,
         checking_actor_id = NULL,
         checking_assignment_id = NULL,
         checking_started_at = NULL,
         checking_stopped = NULL,
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = v_environment
     AND i.id = p_artifact_id
     AND i.confirmed_at IS NULL
     AND i.mapping_version IS NOT NULL;

  DELETE FROM public.imports_migration_held_rows AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_held_rows AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  DELETE FROM public.imports_migration_plan_decisions AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_plan_decisions AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  DELETE FROM public.imports_migration_staged_rows AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_staged_rows AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  DELETE FROM public.imports_migration_plan_revisions AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_plan_revisions AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  DELETE FROM public.imports_migration_mapping_versions AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_mapping_versions AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  IF v_left > 0 THEN
    DELETE FROM public.imports_migration_imports AS t
     WHERE t.tenant_id = p_tenant_id
       AND t.environment = v_environment
       AND t.id = p_artifact_id
       AND t.confirmed_at IS NULL;
  END IF;

  RETURN NOT (
    EXISTS (SELECT FROM public.imports_migration_held_rows AS d
             WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_plan_decisions AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_staged_rows AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_plan_revisions AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_mapping_versions AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_imports AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.id = p_artifact_id
                  AND d.confirmed_at IS NULL));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.standing_legal_holds(
  p_tenant_id uuid,
  p_source text,
  p_artifact_id uuid
)
RETURNS SETOF uuid
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_import_id uuid := p_artifact_id;
BEGIN
  IF p_source = 'uploads' THEN
    SELECT u.origin_import_id INTO STRICT v_import_id
      FROM public.imports_migration_uploads AS u
     WHERE u.tenant_id = p_tenant_id
       AND u.environment = private.imports_environment()
       AND u.id = p_artifact_id;
  ELSIF p_source <> 'imports' THEN
    RAISE EXCEPTION 'imports: the source is not known' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT h.id
    FROM public.imports_migration_legal_holds AS h
   WHERE h.tenant_id = p_tenant_id
     AND h.environment = private.imports_environment()
     AND (h.scope = 'ministry' OR h.import_id = v_import_id)
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_legal_hold_releases AS r
        WHERE r.tenant_id = h.tenant_id
          AND r.environment = h.environment
          AND r.hold_id = h.id);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.import_stored_files(
  p_tenant_id uuid
)
RETURNS TABLE (file_id uuid, import_id uuid)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT i.file_id, i.id
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.file_id IS NOT NULL
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_deletion_log AS d
        WHERE d.tenant_id = i.tenant_id
          AND d.environment = i.environment
          AND d.artifact_id = i.file_id)
  UNION
  SELECT u.id, u.origin_import_id
    FROM public.imports_migration_uploads AS u
   WHERE u.tenant_id = p_tenant_id
     AND u.environment = private.imports_environment()
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_deletion_log AS d
        WHERE d.tenant_id = u.tenant_id
          AND d.environment = u.environment
          AND d.artifact_id = u.id);
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
