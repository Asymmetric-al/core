-- AL-2557 (P30-E01). Phase 30: the background job of an import, and the outcome
-- of each row.
--
-- 1. tenant_guard.confirm_data_import: as before, and it also stores the request
--    for the first chunk, in the transaction that confirms the import. So a
--    confirmed import always has a request. A request that was never sent is sent
--    by the recovery scan of the workflow ledger. The answer names the request
--    while nobody has sent it.
-- 2. tenant_guard.read_import_job: for whom an import runs, what that person
--    needs, and the profile that sets the size of a chunk. No name, no file name.
-- 3. tenant_guard.read_import_chunk: the planned rows of one chunk that have no
--    outcome yet, for the holder of its lease.
-- 4. tenant_guard.record_import_outcomes: one outcome for each of those rows. It
--    counts them on the import, and ends the import with the last one.
-- 5. tenant_guard.read_data_import_outcomes: a human read for the Import page,
--    the rows with one outcome, page by page. Row numbers and safe codes only.
--
-- Functions 2, 3 and 4 are worker entry points: service_role only, through a
-- public wrapper that takes the dispatch request and no organization. The rows of
-- a chunk follow from the stored request and the stored chunk size, never from
-- the caller. A row that is not in the confirmed plan, or not in this chunk, is
-- refused, and then no outcome of the call is stored. An outcome is stored once:
-- a repeated chunk changes nothing.
--
-- Function 3 and function 4 compare the person of the request with the person
-- the import names now, so a chunk does not go on for a person who was replaced
-- after its claim.
--
-- Lock order: the dispatch request, its lease, the import. Confirm locks the
-- import and inserts a request that nobody else can see yet.
--
-- Locks of this file: GRANT and COMMENT on public.imports_migration_row_outcomes
-- take no lock that a reader or a writer waits for.
--
-- Recovery. A second run stops at CREATE FUNCTION tenant_guard.read_import_job
-- (42723) and changes nothing. This file has committed when this read-only check
-- is true:
--   SELECT to_regprocedure('public.read_data_import_outcomes(uuid, uuid, text, integer, integer)') IS NOT NULL;
-- Down: rollback_20270357317000_al2557_import_job.sql, only while no import is confirmed.
-- After the first confirmed import, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

COMMENT ON TABLE public.imports_migration_row_outcomes IS
  'At most one outcome for each row of an import (AL-2557). tenant_guard grants: SELECT, INSERT on public.imports_migration_row_outcomes';
GRANT INSERT ON TABLE public.imports_migration_row_outcomes TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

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

CREATE FUNCTION tenant_guard.read_import_job(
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
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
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

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'import_id', v_import.id,
    'kind', v_import.kind,
    'plan_revision', v_import.plan_revision,
    'acting_profile_id', v_import.acting_profile_id,
    'acting_needs', v_import.acting_needs,
    'profile_id', v_import.profile_id,
    'profile_version', v_import.profile_version);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_import_job(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_import_job(uuid, uuid) TO service_role;

CREATE FUNCTION tenant_guard.read_import_chunk(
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

REVOKE ALL ON FUNCTION tenant_guard.read_import_chunk(uuid, uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_import_chunk(uuid, uuid, bigint) TO service_role;

CREATE FUNCTION tenant_guard.record_import_outcomes(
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

REVOKE ALL ON FUNCTION tenant_guard.record_import_outcomes(uuid, uuid, bigint, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_import_outcomes(uuid, uuid, bigint, jsonb) TO service_role;

CREATE FUNCTION tenant_guard.read_data_import_outcomes(
  p_tenant_id uuid,
  p_import_id uuid,
  p_outcome text,
  p_after_row integer,
  p_limit integer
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
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('ordinal', page.row_number, 'code', page.reason_code)
               ORDER BY page.row_number), '[]'::jsonb)
        FROM (
          SELECT o.row_number, o.reason_code
            FROM public.imports_migration_row_outcomes AS o
           WHERE o.tenant_id = v_import.tenant_id
             AND o.environment = v_import.environment
             AND o.import_id = v_import.id
             AND o.outcome = p_outcome
             AND o.row_number > p_after_row
           ORDER BY o.row_number
           LIMIT least(greatest(p_limit, 1), 200)
        ) AS page));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_data_import_outcomes(uuid, uuid, text, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_data_import_outcomes(uuid, uuid, text, integer, integer) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_import_job(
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

  RETURN tenant_guard.read_import_job(v_tenant, p_dispatch_request_id);
END;
$$;

ALTER FUNCTION public.read_import_job(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_import_job(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_import_job(uuid) TO service_role;

CREATE FUNCTION public.read_import_chunk(
  p_dispatch_request_id uuid,
  p_fencing_token bigint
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

  RETURN tenant_guard.read_import_chunk(v_tenant, p_dispatch_request_id, p_fencing_token);
END;
$$;

ALTER FUNCTION public.read_import_chunk(uuid, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_import_chunk(uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_import_chunk(uuid, bigint) TO service_role;

CREATE FUNCTION public.record_import_outcomes(
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_outcomes jsonb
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

  RETURN tenant_guard.record_import_outcomes(v_tenant, p_dispatch_request_id, p_fencing_token, p_outcomes);
END;
$$;

ALTER FUNCTION public.record_import_outcomes(uuid, bigint, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_import_outcomes(uuid, bigint, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_import_outcomes(uuid, bigint, jsonb) TO service_role;

CREATE FUNCTION public.read_data_import_outcomes(
  p_tenant_id uuid,
  p_import_id uuid,
  p_outcome text,
  p_after_row integer,
  p_limit integer
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_data_import_outcomes(p_tenant_id, p_import_id, p_outcome, p_after_row, p_limit);
$$;

ALTER FUNCTION public.read_data_import_outcomes(uuid, uuid, text, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_data_import_outcomes(uuid, uuid, text, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_data_import_outcomes(uuid, uuid, text, integer, integer) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
