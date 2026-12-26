-- Takes 20270357413000_al2564_xlsx_files.sql back. Only while no Excel file was sent: it stops otherwise.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_uploads AS u WHERE u.file_type = 'xlsx')
     OR EXISTS (SELECT FROM public.imports_migration_imports AS i WHERE i.file_type = 'xlsx')
     OR EXISTS (SELECT FROM public.imports_migration_mapping_versions AS m WHERE m.sheet IS NOT NULL) THEN
    RAISE EXCEPTION 'AL-2564 is in use: repair forward' USING ERRCODE = '55000';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.guard_imports_migration_upload()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'receiving' OR NEW.received_bytes <> 0 THEN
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

  IF (NEW.tenant_id, NEW.environment, NEW.id, NEW.operation_id, NEW.import_revision,
      NEW.started_by, NEW.started_at, NEW.file_type, NEW.file_bytes, NEW.profile_id, NEW.profile_version)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.environment, OLD.id, OLD.operation_id, OLD.import_revision,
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

CREATE OR REPLACE FUNCTION private.forget_imports_migration_file_content()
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

DROP FUNCTION public.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, text, integer);
DROP FUNCTION public.finish_import_file_read(uuid, bigint, text, text, integer, jsonb, jsonb, jsonb, integer, jsonb, integer);
DROP FUNCTION public.stop_import_file_read(uuid, text, jsonb);
DROP FUNCTION public.read_data_import_first_rows(uuid, uuid, uuid, integer);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, text, integer);
DROP FUNCTION tenant_guard.finish_import_file_read(uuid, uuid, bigint, text, text, integer, jsonb, jsonb, jsonb, integer, jsonb, integer);
DROP FUNCTION tenant_guard.stop_import_file_read(uuid, uuid, text, jsonb);
DROP FUNCTION tenant_guard.read_data_import_first_rows(uuid, uuid, uuid, integer);

CREATE OR REPLACE FUNCTION tenant_guard.record_data_import_columns(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_header_row integer,
  p_separator text,
  p_text_encoding text,
  p_columns jsonb,
  p_confirmed boolean,
  p_source_namespace_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_on boolean;
  v_import public.imports_migration_imports%ROWTYPE;
  v_step public.imports_migration_import_steps%ROWTYPE;
  v_version integer;
  v_source_namespace_id uuid;
  v_earlier jsonb;
  v_columns jsonb;
  v_person_id uuid;
  v_now timestamptz;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  v_environment := private.imports_environment();
  v_columns := p_columns;
  v_source_namespace_id := CASE WHEN p_confirmed THEN p_source_namespace_id END;

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = v_environment
     AND i.id = p_import_id
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT s.is_on
    INTO v_on
    FROM public.imports_migration_switch_changes AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.target = v_import.kind
   ORDER BY s.revision DESC
   LIMIT 1;

  IF v_on IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  SELECT s.*
    INTO v_step
    FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.operation_id = p_operation_id;

  IF FOUND THEN
    IF v_step.import_id <> v_import.id OR v_step.step <> (CASE WHEN p_confirmed THEN 'columns_confirmed' ELSE 'header_confirmed' END) THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import));
  END IF;

  IF v_import.revision IS DISTINCT FROM p_expected_revision
     OR v_import.confirmed_at IS NOT NULL
     OR v_import.file_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF p_source_namespace_id IS NOT NULL AND NOT EXISTS (
    SELECT FROM public.imports_migration_source_namespaces AS n
     WHERE n.tenant_id = v_import.tenant_id
       AND n.environment = v_import.environment
       AND n.id = p_source_namespace_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'source_not_found');
  END IF;

  SELECT coalesce(pg_catalog.max(m.version), 0) + 1
    INTO v_version
    FROM public.imports_migration_mapping_versions AS m
   WHERE m.tenant_id = v_import.tenant_id
     AND m.environment = v_import.environment
     AND m.import_id = v_import.id;

  IF pg_catalog.jsonb_typeof(p_columns) = 'array' AND EXISTS (
    SELECT
      FROM pg_catalog.jsonb_array_elements(p_columns) AS c (item)
     WHERE c.item #> '{rules,override}' IS NOT NULL
  ) THEN
    IF EXISTS (
      SELECT
        FROM pg_catalog.jsonb_array_elements(p_columns) AS c (item)
       WHERE c.item #> '{rules,override}' IS NOT NULL
         AND (pg_catalog.jsonb_typeof(c.item #> '{rules,override,reason}') = 'string'
              AND pg_catalog.char_length(pg_catalog.btrim(c.item #>> '{rules,override,reason}', E' \t\r\n'))
                  BETWEEN 1 AND 500) IS NOT TRUE
    ) THEN
      RAISE EXCEPTION 'override_reason_is_not_usable' USING ERRCODE = '22023';
    END IF;

    v_person_id := private.caller_profile_id();

    IF v_person_id IS NULL THEN
      RAISE EXCEPTION 'tenant_guard: the caller has no profile' USING ERRCODE = '42501';
    END IF;

    v_now := pg_catalog.clock_timestamp();

    SELECT m.columns
      INTO v_earlier
      FROM public.imports_migration_mapping_versions AS m
     WHERE m.tenant_id = v_import.tenant_id
       AND m.environment = v_import.environment
       AND m.import_id = v_import.id
       AND m.version = v_import.mapping_version;

    SELECT pg_catalog.jsonb_agg(
             CASE
               WHEN c.item #> '{rules,override}' IS NULL THEN c.item
               ELSE pg_catalog.jsonb_set(
                      c.item, '{rules,override}',
                      coalesce(
                        (SELECT e.item #> '{rules,override}'
                           FROM pg_catalog.jsonb_array_elements(v_earlier) AS e (item)
                          WHERE e.item -> 'column' = c.item -> 'column'
                            AND e.item -> 'header' = c.item -> 'header'
                            AND e.item #>> '{rules,override,reason}'
                                = pg_catalog.btrim(c.item #>> '{rules,override,reason}', E' \t\r\n')
                          LIMIT 1),
                        pg_catalog.jsonb_build_object(
                          'reason', pg_catalog.btrim(c.item #>> '{rules,override,reason}', E' \t\r\n'),
                          'by', v_person_id,
                          'at', v_now)))
             END
             ORDER BY c.place)
      INTO v_columns
      FROM pg_catalog.jsonb_array_elements(p_columns) WITH ORDINALITY AS c (item, place);
  END IF;

  INSERT INTO public.imports_migration_mapping_versions (
    tenant_id, environment, import_id, version, header_row, separator, text_encoding, columns,
    confirmed, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_version, p_header_row, p_separator,
    p_text_encoding, v_columns, p_confirmed, 'run_staging'
  );

  UPDATE public.imports_migration_imports AS i
     SET mapping_version = v_version,
         source_namespace_id = v_source_namespace_id,
         reviewed_plan_revision = CASE WHEN i.source_namespace_id IS NOT DISTINCT FROM v_source_namespace_id
                                       THEN i.reviewed_plan_revision END,
         plan_revision = NULL,
         row_count = NULL,
         new_count = NULL,
         needs_fixing_count = NULL,
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
  RETURNING i.* INTO v_import;

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
    CASE WHEN p_confirmed THEN 'columns_confirmed' ELSE 'header_confirmed' END, v_ctx.actor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_data_import(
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

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'import', pg_catalog.to_jsonb(v_import),
    'check_opened', EXISTS (
      SELECT FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.checking_revision),
    'mapping', (
      SELECT pg_catalog.jsonb_build_object(
               'version', m.version, 'header_row', m.header_row, 'separator', m.separator,
               'text_encoding', m.text_encoding, 'columns', m.columns, 'confirmed', m.confirmed)
        FROM public.imports_migration_mapping_versions AS m
       WHERE m.tenant_id = v_import.tenant_id
         AND m.environment = v_import.environment
         AND m.import_id = v_import.id
         AND m.version = v_import.mapping_version));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.open_import_plan(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_content text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_plan public.imports_migration_plan_revisions%ROWTYPE;
  v_content json;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;

  v_content := p_content::json;

  IF (v_lease.chunk_key = 1
      AND v_content ->> 'schemaVersion' = '3'
      AND v_content ->> 'sourceRef' = v_import.file_id::text
      AND v_content #>> '{mapping,version}' = v_import.mapping_version::text
      AND (v_content ->> 'decisionsFrom')::integer IS NOT DISTINCT FROM v_import.reviewed_plan_revision)
     IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: the plan is not the plan of this request' USING ERRCODE = '22023';
  END IF;

  SELECT p.*
    INTO v_plan
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id
     AND p.environment = v_import.environment
     AND p.import_id = v_import.id
     AND p.revision = v_import.checking_revision;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', CASE WHEN v_plan.content = p_content THEN 'opened' ELSE 'out_of_date' END,
      'tenant_id', v_import.tenant_id);
  END IF;

  INSERT INTO public.imports_migration_plan_revisions (
    tenant_id, environment, import_id, revision, operation_id, mapping_version, schema_version,
    profile_id, profile_version, row_count, content, content_sha256, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.checking_revision,
    v_import.checking_operation_id, v_import.mapping_version, 3,
    v_content #>> '{target,id}', v_content #>> '{target,version}', (v_content ->> 'rowCount')::integer,
    p_content,
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_content, 'UTF8')), 'hex'),
    'run_staging'
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'opened', 'tenant_id', v_import.tenant_id);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_plan_chunk(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;

  IF v_lease.chunk_key = 1 THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'found',
      'tenant_id', v_import.tenant_id,
      'file_id', v_import.file_id,
      'file_type', v_import.file_type,
      'decisions_from', v_import.reviewed_plan_revision,
      'mapping', (
        SELECT pg_catalog.jsonb_build_object(
                 'version', m.version, 'header_row', m.header_row, 'separator', m.separator,
                 'text_encoding', m.text_encoding, 'columns', m.columns, 'confirmed', m.confirmed)
          FROM public.imports_migration_mapping_versions AS m
         WHERE m.tenant_id = v_import.tenant_id
           AND m.environment = v_import.environment
           AND m.import_id = v_import.id
           AND m.version = v_import.mapping_version));
  END IF;

  v_from := (v_lease.chunk_key::bigint - 2) * v_lease.chunk_size;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'row_count', (
      SELECT p.row_count
        FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.checking_revision),
    'source', (
      SELECT pg_catalog.jsonb_build_object(
               'file_id', p.content::json ->> 'sourceRef',
               'mapping_version', p.mapping_version,
               'catalog_revision', p.content::json #>> '{revisions,catalog}',
               'policy_revision', p.content::json #>> '{revisions,policy}',
               'use', p.content::json -> 'use')
        FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.checking_revision),
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', s.row_number, 'source_id', s.file_source_id, 'effects', s.content -> 'effects',
                 'household_rows', CASE WHEN s.household_key IS NULL THEN 0 ELSE (
                                     SELECT pg_catalog.count(*)
                                       FROM public.imports_migration_staged_rows AS h
                                      WHERE h.tenant_id = s.tenant_id
                                        AND h.environment = s.environment
                                        AND h.import_id = s.import_id
                                        AND h.plan_revision = s.plan_revision
                                        AND h.household_key = s.household_key
                                        AND h.planned NOT IN ('needs_fixing', 'held', 'left_out')) END)
               ORDER BY s.position), '[]'::jsonb)
        FROM public.imports_migration_staged_rows AS s
       WHERE s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.checking_revision
         AND s.position > v_from
         AND s.position <= v_from + v_lease.chunk_size
         AND s.planned = 'checking'));
END;
$$;

CREATE FUNCTION tenant_guard.request_data_import_file_read(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_upload_id uuid,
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
    SELECT r.id
      INTO v_request_id
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = v_upload.tenant_id
       AND r.idempotency_key = 'workflow-chunk/import_file/' || v_upload.id::text || '/'
                               || v_upload.read_revision::text || '/1'
       AND r.status = 'pending';

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import), 'upload', tenant_guard.describe_import_upload(v_upload.tenant_id, v_upload.id),
      'request_id', v_request_id);
  END IF;

  IF v_import.revision IS DISTINCT FROM p_expected_revision
     OR v_import.file_id IS DISTINCT FROM v_upload.id OR v_import.confirmed_at IS NOT NULL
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

REVOKE ALL ON FUNCTION tenant_guard.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, text) TO authenticated;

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
  p_code text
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

REVOKE ALL ON FUNCTION tenant_guard.stop_import_file_read(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.stop_import_file_read(uuid, uuid, text) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.describe_import_upload(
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

CREATE FUNCTION public.request_data_import_file_read(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_upload_id uuid,
  p_separator text
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.request_data_import_file_read(p_tenant_id, p_operation_id, p_import_id, p_expected_revision, p_upload_id, p_separator);
$$;

ALTER FUNCTION public.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, text) TO authenticated;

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
  p_code text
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

  RETURN tenant_guard.stop_import_file_read(v_tenant, p_dispatch_request_id, p_code);
END;
$$;

ALTER FUNCTION public.stop_import_file_read(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stop_import_file_read(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.stop_import_file_read(uuid, text) TO service_role;

DELETE FROM public.field_policies
 WHERE (record_type = 'imports_migration_uploads' AND field_key IN ('sheets', 'sheet', 'formula_cells'))
    OR (record_type = 'imports_migration_mapping_versions' AND field_key IN ('sheet', 'sheet_name'));

ALTER TABLE public.imports_migration_uploads
  DROP CONSTRAINT imports_migration_uploads_format_check,
  DROP CONSTRAINT imports_migration_uploads_read_check,
  ADD CONSTRAINT imports_migration_uploads_read_check
    CHECK (pg_catalog.num_nonnulls(row_count, column_ends) IN (0, 2)
           AND (row_count IS NULL
                OR (state = 'clean' AND read_stopped IS NULL AND separator IS NOT NULL AND text_encoding IS NOT NULL))
           AND (samples IS NULL OR (row_count IS NOT NULL AND NOT encoding_confirmed))
           AND (header_reads IS NULL OR row_count IS NOT NULL)
           AND (read_stopped IS NULL OR state IN ('waiting', 'clean'))),
  DROP CONSTRAINT imports_migration_uploads_without_import_check,
  ADD CONSTRAINT imports_migration_uploads_without_import_check
    CHECK (import_id IS NOT NULL
           OR (state <> 'receiving' AND file_name IS NULL AND samples IS NULL AND header_reads IS NULL)),
  DROP CONSTRAINT imports_migration_uploads_file_type_check,
  ADD CONSTRAINT imports_migration_uploads_file_type_check CHECK (file_type IN ('csv', 'tsv', 'txt')),
  DROP COLUMN sheets,
  DROP COLUMN sheet,
  DROP COLUMN formula_cells;

ALTER TABLE public.imports_migration_mapping_versions
  DROP CONSTRAINT imports_migration_mapping_versions_format_check,
  DROP COLUMN sheet,
  DROP COLUMN sheet_name,
  ALTER COLUMN separator SET NOT NULL;

ALTER TABLE public.imports_migration_imports
  DROP CONSTRAINT imports_migration_imports_file_type_check,
  ADD CONSTRAINT imports_migration_imports_file_type_check CHECK (file_type IN ('csv', 'tsv', 'txt'));

NOTIFY pgrst, 'reload schema';

COMMIT;
