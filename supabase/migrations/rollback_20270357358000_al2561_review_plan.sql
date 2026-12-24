-- Rollback of 20270357358000_al2561_review_plan.sql.
-- It refuses while an import has a plan of the job, waits for one, or holds a decision:
-- the older functions cannot read its groups. Run it before the rollback of
-- 20270357352550_al2557_import_job.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.imports_migration_imports, public.imports_migration_staged_rows
  IN ACCESS EXCLUSIVE MODE;
DO $unused$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_imports WHERE checking_revision IS NOT NULL)
     OR EXISTS (SELECT FROM public.imports_migration_plan_revisions WHERE schema_version = 3)
     OR EXISTS (SELECT FROM public.imports_migration_import_steps WHERE step = 'rows_decided') THEN
    RAISE EXCEPTION 'An import has a review plan. Keep its groups and repair forward.';
  END IF;
END;
$unused$;

DROP FUNCTION public.request_data_import_plan(uuid, uuid, uuid, integer);
DROP FUNCTION public.decide_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, jsonb, integer, boolean);
DROP FUNCTION public.read_import_review_rows(uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer);
DROP FUNCTION public.read_import_review_records(uuid, uuid, uuid, integer, text, text);
DROP FUNCTION public.read_import_plan_job(uuid);
DROP FUNCTION public.read_import_plan_chunk(uuid, bigint);
DROP FUNCTION public.open_import_plan(uuid, bigint, text);
DROP FUNCTION public.stage_import_plan_rows(uuid, bigint, integer, jsonb);
DROP FUNCTION public.record_import_plan_rows(uuid, bigint, jsonb);
DROP FUNCTION public.finish_import_plan(uuid, bigint);
DROP FUNCTION public.stop_import_plan(uuid, text);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.request_data_import_plan(uuid, uuid, uuid, integer);
DROP FUNCTION tenant_guard.decide_import_review_rows(uuid, uuid, uuid, uuid, uuid, integer, text, text, jsonb, integer, boolean);
DROP FUNCTION tenant_guard.read_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer);
DROP FUNCTION tenant_guard.read_import_review_records(uuid, uuid, uuid, uuid, integer, text, text);
DROP FUNCTION tenant_guard.read_import_plan_job(uuid, uuid);
DROP FUNCTION tenant_guard.read_import_plan_chunk(uuid, uuid, bigint);
DROP FUNCTION tenant_guard.open_import_plan(uuid, uuid, bigint, text);
DROP FUNCTION tenant_guard.stage_import_plan_rows(uuid, uuid, bigint, integer, jsonb);
DROP FUNCTION tenant_guard.record_import_plan_rows(uuid, uuid, bigint, jsonb);
DROP FUNCTION tenant_guard.finish_import_plan(uuid, uuid, bigint);
DROP FUNCTION tenant_guard.stop_import_plan(uuid, uuid, text);

CREATE OR REPLACE FUNCTION tenant_guard.open_data_import_plan(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_content text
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
  v_plan public.imports_migration_plan_revisions%ROWTYPE;
  v_content json;
  v_revision integer;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  v_environment := private.imports_environment();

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
    IF v_step.import_id <> v_import.id OR v_step.step <> 'plan_built' THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import));
  END IF;

  IF v_import.revision IS DISTINCT FROM p_expected_revision
     OR v_import.confirmed_at IS NOT NULL
     OR NOT EXISTS (
       SELECT FROM public.imports_migration_mapping_versions AS m
        WHERE m.tenant_id = v_import.tenant_id
          AND m.environment = v_import.environment
          AND m.import_id = v_import.id
          AND m.version = v_import.mapping_version
          AND m.confirmed) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  SELECT p.*
    INTO v_plan
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.environment = v_environment
     AND p.operation_id = p_operation_id;

  IF FOUND THEN
    IF v_plan.import_id <> v_import.id OR v_plan.content IS DISTINCT FROM p_content THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'opened', 'plan_revision', v_plan.revision);
  END IF;

  SELECT coalesce(pg_catalog.max(p.revision), 0) + 1
    INTO v_revision
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id
     AND p.environment = v_import.environment
     AND p.import_id = v_import.id;

  v_content := p_content::json;

  INSERT INTO public.imports_migration_plan_revisions (
    tenant_id, environment, import_id, revision, operation_id, mapping_version, schema_version,
    profile_id, profile_version, row_count, content, content_sha256, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_revision, p_operation_id,
    v_import.mapping_version, (v_content ->> 'schemaVersion')::integer,
    v_content #>> '{target,id}', v_content #>> '{target,version}',
    CASE v_content ->> 'schemaVersion'
      WHEN '1' THEN pg_catalog.json_array_length(v_content -> 'rows')
      ELSE (v_content ->> 'rowCount')::integer
    END,
    p_content,
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_content, 'UTF8')), 'hex'),
    'run_staging'
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'opened', 'plan_revision', v_revision);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.stage_data_import_rows(
  p_tenant_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_first_position integer,
  p_rows jsonb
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
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  v_environment := private.imports_environment();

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

  IF v_import.confirmed_at IS NOT NULL
     OR coalesce(p_plan_revision <= v_import.plan_revision, false)
     OR NOT EXISTS (
       SELECT FROM public.imports_migration_plan_revisions AS p
        WHERE p.tenant_id = v_import.tenant_id
          AND p.environment = v_import.environment
          AND p.import_id = v_import.id
          AND p.revision = p_plan_revision
          AND p.mapping_version = v_import.mapping_version) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  INSERT INTO public.imports_migration_staged_rows (
    tenant_id, environment, import_id, plan_revision, row_number, position, planned, content,
    retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id, p_plan_revision,
         (r.content ->> 'ordinal')::integer, p_first_position + r.place::integer - 1,
         CASE r.content ->> 'disposition' WHEN 'proposed' THEN 'new' ELSE 'needs_fixing' END,
         r.content, 'run_staging'
    FROM pg_catalog.jsonb_array_elements(p_rows) WITH ORDINALITY AS r (content, place)
  ON CONFLICT (tenant_id, environment, import_id, plan_revision, row_number) DO NOTHING;

  RETURN pg_catalog.jsonb_build_object('outcome', 'staged');
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.finish_data_import_plan(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_plan_revision integer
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
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  v_environment := private.imports_environment();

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
    IF v_step.import_id <> v_import.id OR v_step.step <> 'plan_built' THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import));
  END IF;

  IF v_import.confirmed_at IS NOT NULL
     OR coalesce(p_plan_revision <= v_import.plan_revision, false)
     OR NOT EXISTS (
       SELECT FROM public.imports_migration_plan_revisions AS p
        WHERE p.tenant_id = v_import.tenant_id
          AND p.environment = v_import.environment
          AND p.import_id = v_import.id
          AND p.revision = p_plan_revision
          AND p.operation_id = p_operation_id
          AND p.mapping_version = v_import.mapping_version) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  UPDATE public.imports_migration_imports AS i
     SET status = 'ready_to_review',
         plan_revision = p_plan_revision,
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
    'plan_built', v_ctx.actor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.confirm_data_import(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_plan_revision integer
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
  v_plan public.imports_migration_plan_revisions%ROWTYPE;
  v_content jsonb;
  v_person_id uuid;
  v_key text;
  v_request_id uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  v_environment := private.imports_environment();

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

  IF v_import.plan_revision IS NULL
     OR v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  v_key := 'workflow-chunk/import/' || v_import.id::text || '/' || v_import.plan_revision::text || '/1';

  IF v_import.confirmed_at IS NOT NULL THEN
    SELECT r.id
      INTO v_request_id
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.idempotency_key = v_key
       AND r.status = 'pending';

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import), 'request_id', v_request_id);
  END IF;

  PERFORM
    FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.operation_id = p_operation_id;

  IF FOUND THEN
    RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
  END IF;

  IF v_import.needs_fixing_count > 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'needs_fixing');
  END IF;

  IF v_import.row_count = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'nothing_to_add');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('imports_active:' || v_ctx.tenant_id::text, 0));

  IF EXISTS (
    SELECT FROM private.import_batches AS b
     WHERE b.tenant_id = v_ctx.tenant_id
       AND (b.state IN ('committing', 'reversing')
            OR (b.state = 'paused' AND b.phase IN ('apply', 'reverse')))
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'other_import_running');
  END IF;

  v_person_id := private.caller_profile_id();

  IF v_person_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no profile' USING ERRCODE = '42501';
  END IF;

  SELECT p.*
    INTO STRICT v_plan
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id
     AND p.environment = v_import.environment
     AND p.import_id = v_import.id
     AND p.revision = v_import.plan_revision;

  v_content := v_plan.content::jsonb;

  UPDATE public.imports_migration_imports AS i
     SET status = 'importing',
         confirmed_by = v_ctx.actor_id,
         confirmed_at = pg_catalog.clock_timestamp(),
         acting_profile_id = v_person_id,
         acting_needs = '[{"key": "imports.run"}]'::jsonb,
         file_sha256 = v_content ->> 'sourceDigest',
         plan_sha256 = v_plan.content_sha256,
         schema_version = v_plan.schema_version,
         profile_id = v_plan.profile_id,
         profile_version = v_plan.profile_version,
         mapped_fields = (
           SELECT pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object('column', c.item -> 'column', 'field', c.item -> 'field')
                    ORDER BY c.place)
             FROM pg_catalog.jsonb_array_elements(v_content #> '{mapping,columns}')
                    WITH ORDINALITY AS c (item, place)),
         retention_class = 'run_evidence',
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
    'import_confirmed', v_ctx.actor_id, 'run_evidence'
  );

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  )
  VALUES (
    v_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import', v_import.id::text, v_key,
    pg_catalog.jsonb_build_object(
      'planRevision', v_import.plan_revision, 'chunk', 1, 'actorId', v_person_id)
  )
  RETURNING id INTO v_request_id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import), 'request_id', v_request_id);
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

CREATE OR REPLACE FUNCTION tenant_guard.read_import_chunk(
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
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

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
      AND v_request.subject_type = 'import'
      AND v_request.subject_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT l.*
    INTO v_lease
    FROM public.workflow_chunk_leases AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.subject_type = v_request.subject_type
     AND l.subject_id = v_request.subject_id
     AND l.plan_revision = (v_request.context ->> 'planRevision')::integer
     AND l.chunk_key = (v_request.context ->> 'chunk')::integer;

  IF (v_lease.dispatch_request_id = p_dispatch_request_id
      AND v_lease.fencing_token = p_fencing_token
      AND v_lease.status = 'leased'
      AND v_lease.lease_expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;

  IF v_lease.chunk_size IS NULL THEN
    RAISE EXCEPTION 'imports: the chunk has no size' USING ERRCODE = '22023';
  END IF;

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = v_request.subject_id::uuid
     AND i.confirmed_at IS NOT NULL;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF (v_import.plan_revision = v_lease.plan_revision
      AND v_import.acting_profile_id::text = v_request.context ->> 'actorId') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'replaced');
  END IF;

  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'row_count', v_import.row_count,
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(s.content ORDER BY s.position), '[]'::jsonb)
        FROM public.imports_migration_staged_rows AS s
       WHERE s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision
         AND s.position > v_from
         AND s.position <= v_from + v_lease.chunk_size
         AND NOT EXISTS (
           SELECT FROM public.imports_migration_row_outcomes AS o
            WHERE o.tenant_id = s.tenant_id
              AND o.environment = s.environment
              AND o.import_id = s.import_id
              AND o.row_number = s.row_number)));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.record_import_outcomes(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_outcomes jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
  v_planned integer;
  v_outcome text;
  v_added integer;
  v_not_added integer;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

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
      AND v_request.subject_type = 'import'
      AND v_request.subject_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT l.*
    INTO v_lease
    FROM public.workflow_chunk_leases AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.subject_type = v_request.subject_type
     AND l.subject_id = v_request.subject_id
     AND l.plan_revision = (v_request.context ->> 'planRevision')::integer
     AND l.chunk_key = (v_request.context ->> 'chunk')::integer
     FOR UPDATE OF l;

  IF (v_lease.dispatch_request_id = p_dispatch_request_id
      AND v_lease.fencing_token = p_fencing_token
      AND v_lease.status = 'leased'
      AND v_lease.lease_expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;

  IF v_lease.chunk_size IS NULL THEN
    RAISE EXCEPTION 'imports: the chunk has no size' USING ERRCODE = '22023';
  END IF;

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = v_request.subject_id::uuid
     AND i.confirmed_at IS NOT NULL
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF (v_import.plan_revision = v_lease.plan_revision
      AND v_import.acting_profile_id::text = v_request.context ->> 'actorId') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'replaced');
  END IF;

  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  IF v_import.status <> 'importing' THEN
    RAISE EXCEPTION 'imports: the import is not importing' USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(p_outcomes) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the outcomes are not a list' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.count(*)
    INTO v_planned
    FROM pg_catalog.jsonb_to_recordset(p_outcomes) AS g (row_number integer)
    JOIN public.imports_migration_staged_rows AS s
      ON s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.row_number = g.row_number
     AND s.planned = 'new'
     AND s.position > v_from
     AND s.position <= v_from + v_lease.chunk_size;

  IF v_planned <> pg_catalog.jsonb_array_length(p_outcomes) THEN
    RAISE EXCEPTION 'imports: a row is not in this chunk of the plan' USING ERRCODE = '22023';
  END IF;

  v_added := 0;
  v_not_added := 0;

  FOR v_outcome IN
    INSERT INTO public.imports_migration_row_outcomes (
      tenant_id, environment, import_id, row_number, outcome, reason_code, added_record_id, retention_class
    )
    SELECT v_import.tenant_id, v_import.environment, v_import.id,
           g.row_number, g.outcome, g.reason_code, g.added_record_id, 'run_evidence'
      FROM pg_catalog.jsonb_to_recordset(p_outcomes)
             AS g (row_number integer, outcome text, reason_code text, added_record_id uuid)
    ON CONFLICT (tenant_id, environment, import_id, row_number) DO NOTHING
    RETURNING outcome
  LOOP
    IF v_outcome = 'added' THEN
      v_added := v_added + 1;
    ELSE
      v_not_added := v_not_added + 1;
    END IF;
  END LOOP;

  IF v_added + v_not_added > 0 THEN
    v_added := v_import.written_count + v_added;
    v_not_added := v_import.not_written_count + v_not_added;

    UPDATE public.imports_migration_imports AS i
       SET written_count = v_added,
           not_written_count = v_not_added,
           status = CASE WHEN v_added + v_not_added < i.row_count THEN 'importing'
                         WHEN v_not_added = 0 THEN 'done'
                         ELSE 'needs_attention' END,
           finished_at = CASE WHEN v_added + v_not_added < i.row_count THEN NULL
                              ELSE pg_catalog.clock_timestamp() END,
           revision = i.revision + 1,
           updated_at = pg_catalog.clock_timestamp()
     WHERE i.tenant_id = v_import.tenant_id
       AND i.environment = v_import.environment
       AND i.id = v_import.id
    RETURNING i.* INTO v_import;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'tenant_id', v_import.tenant_id,
    'status', v_import.status,
    'written_count', v_import.written_count,
    'not_written_count', v_import.not_written_count);
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL
   AND (record_type = 'imports_migration_plan_decisions'
        OR (record_type = 'imports_migration_imports'
            AND field_key IN ('last_plan_revision', 'reviewed_plan_revision', 'needs_decision_count',
              'fill_in_count', 'no_change_count', 'kept_count', 'left_out_count', 'held_count',
              'checking_revision', 'checking_operation_id', 'checking_profile_id', 'checking_actor_id',
              'checking_started_at', 'checking_stopped'))
        OR (record_type = 'imports_migration_staged_rows'
            AND field_key IN ('reason_code', 'record_id', 'record_revision', 'matched_by', 'match_planned',
              'refused_choice', 'refused_fields', 'decision', 'file_source_id', 'content_key', 'changes')));

DROP FUNCTION tenant_guard.hold_import_plan(uuid, uuid, bigint, boolean);
DROP TABLE public.imports_migration_plan_decisions;

DROP TRIGGER imports_migration_staged_rows_no_mutate ON public.imports_migration_staged_rows;
DROP FUNCTION private.guard_imports_migration_staged_row();
CREATE TRIGGER imports_migration_staged_rows_no_mutate
  BEFORE UPDATE ON public.imports_migration_staged_rows
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_staged_rows
  ENABLE ALWAYS TRIGGER imports_migration_staged_rows_no_mutate;
REVOKE UPDATE ON TABLE public.imports_migration_staged_rows FROM tenant_guard;
COMMENT ON TABLE public.imports_migration_staged_rows IS
  'The planned rows of a plan (AL-2557). tenant_guard grants: SELECT, INSERT on public.imports_migration_staged_rows';

DROP INDEX public.imports_migration_staged_rows_content_idx;
DROP INDEX public.imports_migration_staged_rows_group_idx;
ALTER TABLE public.imports_migration_staged_rows
  DROP CONSTRAINT imports_migration_staged_rows_group_check,
  DROP CONSTRAINT imports_migration_staged_rows_match_check,
  DROP CONSTRAINT imports_migration_staged_rows_planned_check,
  ADD CONSTRAINT imports_migration_staged_rows_planned_check CHECK (planned IN ('new', 'needs_fixing')),
  DROP CONSTRAINT imports_migration_staged_rows_content_check,
  ADD CONSTRAINT imports_migration_staged_rows_content_check
    CHECK ((content ->> 'ordinal' = row_number::text
            AND content ->> 'disposition'
                = CASE planned WHEN 'new' THEN 'proposed' ELSE 'needs_correction' END) IS TRUE),
  DROP COLUMN decision,
  DROP COLUMN refused_fields,
  DROP COLUMN refused_choice,
  DROP COLUMN changes,
  DROP COLUMN match_planned,
  DROP COLUMN matched_by,
  DROP COLUMN record_revision,
  DROP COLUMN record_id,
  DROP COLUMN reason_code,
  DROP COLUMN content_key,
  DROP COLUMN file_source_id;

ALTER TABLE public.imports_migration_import_steps
  DROP CONSTRAINT imports_migration_import_steps_step_check,
  ADD CONSTRAINT imports_migration_import_steps_step_check
    CHECK (step IN ('draft_started', 'file_recorded', 'header_confirmed', 'columns_confirmed', 'plan_built', 'import_confirmed'));

CREATE OR REPLACE FUNCTION private.guard_imports_migration_import()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_identity text[] := ARRAY['tenant_id', 'environment', 'id', 'kind', 'created_by', 'created_at'];
  v_after_confirm text[] := ARRAY['status', 'revision', 'updated_at', 'written_count',
    'not_written_count', 'acting_profile_id', 'acting_needs', 'finished_at', 'name', 'file_name'];
  v_when_finished text[] := ARRAY['name', 'file_name'];
  v_new jsonb;
  v_old jsonb;
  v_planned integer;
  v_last integer;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'imports_migration_import_is_kept' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.confirmed_at IS NOT NULL THEN
      RAISE EXCEPTION 'imports_migration_import_is_kept' USING ERRCODE = '23514';
    END IF;

    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.revision <> 1 THEN
      RAISE EXCEPTION 'imports_migration_import_starts_as_draft' USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  v_new := pg_catalog.to_jsonb(NEW);
  v_old := pg_catalog.to_jsonb(OLD);

  IF v_new = v_old THEN
    RETURN NEW;
  END IF;

  IF (OLD.status IN ('done', 'needs_attention')
      AND v_new - v_when_finished <> v_old - v_when_finished)
     OR NEW.revision < OLD.revision
     OR EXISTS (SELECT FROM pg_catalog.unnest(v_identity) AS f (field)
                 WHERE v_new -> f.field IS DISTINCT FROM v_old -> f.field)
     OR (OLD.confirmed_at IS NOT NULL
         AND (v_new - v_after_confirm <> v_old - v_after_confirm
              OR (NEW.file_name IS NOT NULL AND NEW.file_name IS DISTINCT FROM OLD.file_name)))
  THEN
    RAISE EXCEPTION 'imports_migration_import_is_fixed' USING ERRCODE = '23514';
  END IF;

  IF NEW.plan_revision IS NOT NULL AND NEW.plan_revision IS DISTINCT FROM OLD.plan_revision THEN
    SELECT p.row_count
      INTO v_planned
      FROM public.imports_migration_plan_revisions AS p
     WHERE p.tenant_id = NEW.tenant_id
       AND p.environment = NEW.environment
       AND p.import_id = NEW.id
       AND p.revision = NEW.plan_revision
       AND p.mapping_version = NEW.mapping_version;

    SELECT pg_catalog.count(*),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'new'),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'needs_fixing'),
           coalesce(pg_catalog.max(r.position), 0)
      INTO NEW.row_count, NEW.new_count, NEW.needs_fixing_count, v_last
      FROM public.imports_migration_staged_rows AS r
     WHERE r.tenant_id = NEW.tenant_id
       AND r.environment = NEW.environment
       AND r.import_id = NEW.id
       AND r.plan_revision = NEW.plan_revision;

    IF NEW.row_count IS DISTINCT FROM v_planned OR NEW.row_count <> v_last THEN
      RAISE EXCEPTION 'imports_migration_plan_is_incomplete' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.plan_revision IS NOT NULL
    AND (NEW.mapping_version, NEW.row_count, NEW.new_count, NEW.needs_fixing_count)
        IS DISTINCT FROM (OLD.mapping_version, OLD.row_count, OLD.new_count, OLD.needs_fixing_count)
  THEN
    RAISE EXCEPTION 'imports_migration_import_is_fixed' USING ERRCODE = '23514';
  END IF;

  IF NEW.status IN ('done', 'needs_attention')
     AND (NEW.written_count, NEW.not_written_count) <> (
       SELECT pg_catalog.count(*) FILTER (WHERE o.outcome = 'added'),
              pg_catalog.count(*) FILTER (WHERE o.outcome = 'not_added')
         FROM public.imports_migration_row_outcomes AS o
        WHERE o.tenant_id = NEW.tenant_id
          AND o.environment = NEW.environment
          AND o.import_id = NEW.id)
  THEN
    RAISE EXCEPTION 'imports_migration_outcomes_are_incomplete' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

ALTER TABLE public.imports_migration_imports
  DROP CONSTRAINT imports_migration_imports_group_counts_check,
  DROP CONSTRAINT imports_migration_imports_checking_check,
  DROP CONSTRAINT imports_migration_imports_review_counts_check,
  DROP CONSTRAINT imports_migration_imports_confirmed_plan_check,
  DROP CONSTRAINT imports_migration_imports_outcome_counts_check,
  DROP CONSTRAINT imports_migration_imports_end_check,
  DROP COLUMN last_plan_revision,
  DROP COLUMN reviewed_plan_revision,
  DROP COLUMN needs_decision_count,
  DROP COLUMN fill_in_count,
  DROP COLUMN no_change_count,
  DROP COLUMN kept_count,
  DROP COLUMN left_out_count,
  DROP COLUMN held_count,
  DROP COLUMN checking_revision,
  DROP COLUMN checking_operation_id,
  DROP COLUMN checking_profile_id,
  DROP COLUMN checking_actor_id,
  DROP COLUMN checking_started_at,
  DROP COLUMN checking_stopped,
  ADD CONSTRAINT imports_migration_imports_review_counts_check
    CHECK (new_count + needs_fixing_count = row_count),
  ADD CONSTRAINT imports_migration_imports_confirmed_plan_check
    CHECK (confirmed_at IS NULL
           OR (plan_revision IS NOT NULL AND row_count > 0 AND needs_fixing_count = 0)),
  ADD CONSTRAINT imports_migration_imports_outcome_counts_check
    CHECK (written_count + not_written_count
           <= CASE WHEN confirmed_at IS NULL THEN 0 ELSE row_count END),
  ADD CONSTRAINT imports_migration_imports_end_check
    CHECK (CASE status
             WHEN 'done' THEN finished_at IS NOT NULL AND written_count = row_count
             WHEN 'needs_attention' THEN finished_at IS NOT NULL AND not_written_count > 0
                                         AND written_count + not_written_count = row_count
             ELSE finished_at IS NULL
           END);

NOTIFY pgrst, 'reload schema';

COMMIT;
