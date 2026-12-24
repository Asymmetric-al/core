-- Rollback of 20270357280000_al2553_chunk_acting_person.sql. Run it only after
-- the build that names an acting person is rolled back.
-- It refuses while a chunk records a person: dropping the column would forget
-- for whom rows were written.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.workflow_chunk_leases IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
  IF EXISTS (SELECT FROM public.workflow_chunk_leases AS l WHERE l.actor_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Chunks record an acting person. Keep the column and repair forward.';
  END IF;
END;
$empty$;

DROP FUNCTION public.pause_workflow_chunk(uuid, uuid, bigint, integer);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.pause_workflow_chunk(uuid, uuid, bigint, integer);

CREATE OR REPLACE FUNCTION tenant_guard.claim_workflow_chunk(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_lease_seconds integer,
  p_held_token bigint DEFAULT NULL,
  p_recovery_limit integer DEFAULT NULL,
  p_chunk_size integer DEFAULT NULL,
  p_stop boolean DEFAULT false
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
  v_revision integer;
  v_chunk integer;
  v_now timestamptz;
  v_given_up boolean;
  v_held_elsewhere boolean;
  v_size integer;
  v_new boolean;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF p_stop IS NULL OR p_recovery_limit < 1 OR p_chunk_size < 1
     OR (p_stop OR p_lease_seconds BETWEEN 1 AND 86400) IS NOT TRUE THEN
    RAISE EXCEPTION 'A chunk lease lasts 1 to 86400 seconds; a recovery limit and a chunk size are at least 1'
      USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_request
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id
     AND r.workflow_name = 'workflows/chunk.requested'
     FOR NO KEY UPDATE OF r;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: chunk request not found in entered tenant'
      USING ERRCODE = '42501';
  END IF;

  IF (v_request.context ->> 'planRevision' ~ '^[1-9][0-9]{0,8}$'
      AND v_request.context ->> 'chunk' ~ '^[1-9][0-9]{0,8}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'A chunk request names its plan revision and chunk' USING ERRCODE = '22023';
  END IF;

  v_revision := (v_request.context ->> 'planRevision')::integer;
  v_chunk := (v_request.context ->> 'chunk')::integer;

  v_given_up := v_request.status = 'dead_letter'
    OR COALESCE(v_request.dispatch_attempts >= p_recovery_limit, false);

  -- Claims of different chunks share no row lock, so the first size of a
  -- revision is settled under a lock of its own.
  IF p_chunk_size IS NOT NULL AND NOT p_stop AND NOT EXISTS (
    SELECT 1
      FROM public.workflow_chunk_leases AS l
     WHERE l.tenant_id = p_tenant_id
       AND l.subject_type = v_request.subject_type
       AND l.subject_id = v_request.subject_id
       AND l.plan_revision = v_revision
       AND l.chunk_size IS NOT NULL
  ) THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'workflow_chunk_size:' || p_tenant_id::text || '/' || v_request.subject_type
        || '/' || v_request.subject_id || '/' || v_revision::text, 0));
  END IF;

  SELECT l.chunk_size INTO v_size
    FROM public.workflow_chunk_leases AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.subject_type = v_request.subject_type
     AND l.subject_id = v_request.subject_id
     AND l.plan_revision = v_revision
     AND l.chunk_size IS NOT NULL
   ORDER BY l.chunk_key
   LIMIT 1;

  v_size := COALESCE(v_size, p_chunk_size);

  v_new := false;

  IF NOT p_stop AND NOT v_given_up THEN
    INSERT INTO public.workflow_chunk_leases AS l
      (tenant_id, subject_type, subject_id, plan_revision, chunk_key,
       dispatch_request_id, fencing_token, chunk_size, status, lease_expires_at)
    VALUES
      (p_tenant_id, v_request.subject_type, v_request.subject_id, v_revision, v_chunk,
       p_dispatch_request_id, 1, v_size, 'leased',
       pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => p_lease_seconds))
    ON CONFLICT (tenant_id, subject_type, subject_id, plan_revision, chunk_key) DO NOTHING
    RETURNING l.* INTO v_lease;

    v_new := FOUND;
  END IF;

  IF NOT v_new THEN
    SELECT l.* INTO v_lease
      FROM public.workflow_chunk_leases AS l
     WHERE l.tenant_id = p_tenant_id
       AND l.subject_type = v_request.subject_type
       AND l.subject_id = v_request.subject_id
       AND l.plan_revision = v_revision
       AND l.chunk_key = v_chunk
       FOR UPDATE OF l;
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_held_elsewhere := NOT v_new
    AND COALESCE(v_lease.lease_expires_at > v_now, false)
    AND v_lease.fencing_token IS DISTINCT FROM p_held_token;

  IF p_stop THEN
    IF NOT v_held_elsewhere THEN
      UPDATE public.workflow_chunk_leases AS l
         SET lease_expires_at = v_now
       WHERE l.tenant_id = p_tenant_id
         AND l.subject_type = v_request.subject_type
         AND l.subject_id = v_request.subject_id
         AND l.plan_revision = v_revision
         AND l.chunk_key = v_chunk
         AND l.lease_expires_at > v_now;

      UPDATE public.workflow_dispatch_requests AS r
         SET lease_expires_at = NULL
       WHERE r.id = p_dispatch_request_id
         AND r.tenant_id = p_tenant_id
         AND r.lease_expires_at IS NOT NULL;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'stopped',
      'tenant_id', tenant_guard.current_tenant_id()
    );
  END IF;

  IF v_lease.status = 'completed' THEN
    UPDATE public.workflow_dispatch_requests AS r
       SET lease_expires_at = NULL
     WHERE r.id = p_dispatch_request_id
       AND r.tenant_id = p_tenant_id
       AND r.lease_expires_at IS NOT NULL;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'completed',
      'tenant_id', tenant_guard.current_tenant_id(),
      'result', v_lease.result,
      'next_request', (
        SELECT pg_catalog.to_jsonb(n.*)
          FROM public.workflow_dispatch_requests AS n
         WHERE n.tenant_id = p_tenant_id
           AND n.idempotency_key = 'workflow-chunk/' || v_request.subject_type || '/'
             || v_request.subject_id || '/' || v_revision::text || '/' || (v_chunk + 1)::text
      )
    );
  END IF;

  IF v_held_elsewhere AND v_request.status <> 'dead_letter' THEN
    -- The scan looks at this request again when the other lease ends.
    IF p_recovery_limit IS NOT NULL THEN
      UPDATE public.workflow_dispatch_requests AS r
         SET lease_expires_at = v_lease.lease_expires_at
       WHERE r.id = p_dispatch_request_id
         AND r.tenant_id = p_tenant_id;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'not_acquired',
      'tenant_id', tenant_guard.current_tenant_id(),
      'retry_after_seconds',
      pg_catalog.ceil(EXTRACT(EPOCH FROM v_lease.lease_expires_at - v_now))::integer
    );
  END IF;

  IF v_given_up THEN
    IF v_request.status = 'dead_letter' THEN
      UPDATE public.workflow_dispatch_requests AS r
         SET lease_expires_at = NULL
       WHERE r.id = p_dispatch_request_id
         AND r.tenant_id = p_tenant_id
         AND r.lease_expires_at IS NOT NULL;
    ELSE
      UPDATE public.workflow_dispatch_requests AS r
         SET status = 'dead_letter',
             dead_letter_at = v_now,
             lease_expires_at = NULL,
             last_error_code = 'workflow_chunk_abandoned',
             last_error_message = NULL
       WHERE r.id = p_dispatch_request_id
         AND r.tenant_id = p_tenant_id;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'abandoned',
      'tenant_id', tenant_guard.current_tenant_id()
    );
  END IF;

  IF NOT v_new THEN
    UPDATE public.workflow_chunk_leases AS l
       SET fencing_token = l.fencing_token + 1,
           chunk_size = v_size,
           lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
           dispatch_request_id = p_dispatch_request_id
     WHERE l.tenant_id = p_tenant_id
       AND l.subject_type = v_request.subject_type
       AND l.subject_id = v_request.subject_id
       AND l.plan_revision = v_revision
       AND l.chunk_key = v_chunk
    RETURNING l.* INTO v_lease;
  END IF;

  UPDATE public.workflow_dispatch_requests AS r
     SET lease_expires_at = v_lease.lease_expires_at,
         dispatch_attempts = r.dispatch_attempts
           + CASE WHEN p_recovery_limit IS NULL THEN 0 ELSE 1 END
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'claimed',
    'tenant_id', tenant_guard.current_tenant_id(),
    'fencing_token', v_lease.fencing_token,
    'chunk_size', v_lease.chunk_size,
    'lease_expires_at', v_lease.lease_expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.complete_workflow_chunk(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_result jsonb,
  p_has_next boolean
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
  v_now timestamptz;
  v_next_key text;
  v_outcome text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF p_has_next IS NULL
     OR (pg_catalog.jsonb_typeof(p_result) = 'object'
         AND pg_catalog.octet_length(p_result::text) <= 8192) IS NOT TRUE THEN
    RAISE EXCEPTION 'A completion carries one small result object and says whether a chunk follows'
      USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_request
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id
     AND r.workflow_name = 'workflows/chunk.requested'
     FOR NO KEY UPDATE OF r;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: chunk request not found in entered tenant'
      USING ERRCODE = '42501';
  END IF;

  SELECT l.* INTO v_lease
    FROM public.workflow_chunk_leases AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.subject_type = v_request.subject_type
     AND l.subject_id = v_request.subject_id
     AND l.plan_revision = (v_request.context ->> 'planRevision')::integer
     AND l.chunk_key = (v_request.context ->> 'chunk')::integer
     FOR UPDATE OF l;

  v_now := pg_catalog.clock_timestamp();
  v_next_key := 'workflow-chunk/' || v_request.subject_type || '/' || v_request.subject_id
    || '/' || v_lease.plan_revision::text || '/' || (v_lease.chunk_key + 1)::text;

  IF v_lease.status = 'completed' AND v_lease.fencing_token = p_fencing_token THEN
    v_outcome := 'replayed';
  ELSE
    UPDATE public.workflow_chunk_leases AS l
       SET status = 'completed',
           lease_expires_at = NULL,
           result = p_result,
           completed_at = v_now
     WHERE l.tenant_id = p_tenant_id
       AND l.subject_type = v_lease.subject_type
       AND l.subject_id = v_lease.subject_id
       AND l.plan_revision = v_lease.plan_revision
       AND l.chunk_key = v_lease.chunk_key
       AND l.fencing_token = p_fencing_token
       AND l.lease_expires_at > v_now
    RETURNING l.* INTO v_lease;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
    END IF;

    v_outcome := 'completed';

    IF p_has_next THEN
      INSERT INTO public.workflow_dispatch_requests
        (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context)
      VALUES
        (p_tenant_id, v_request.product_area, v_request.workflow_name,
         v_request.subject_type, v_request.subject_id, v_next_key,
         pg_catalog.jsonb_build_object(
           'planRevision', v_lease.plan_revision, 'chunk', v_lease.chunk_key + 1))
      ON CONFLICT (tenant_id, idempotency_key) DO NOTHING;
    END IF;
  END IF;

  UPDATE public.workflow_dispatch_requests AS r
     SET lease_expires_at = NULL
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id
     AND r.lease_expires_at IS NOT NULL;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'tenant_id', tenant_guard.current_tenant_id(),
    'result', v_lease.result,
    'next_request', (
      SELECT pg_catalog.to_jsonb(n.*)
        FROM public.workflow_dispatch_requests AS n
       WHERE n.tenant_id = p_tenant_id
         AND n.idempotency_key = v_next_key
    )
  );
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DO $allowlist$
DECLARE
  v_rule text;
  v_branch text := $branch$ OR ((workflow_name = 'workflows/chunk.requested'::text) AND (status = 'pending'::text) AND (dispatch_attempts = 0) AND (context = jsonb_build_object('planRevision', (context -> 'planRevision'::text), 'chunk', (context -> 'chunk'::text), 'actorId', (context -> 'actorId'::text))) AND (jsonb_typeof((context -> 'planRevision'::text)) = 'number'::text) AND (jsonb_typeof((context -> 'chunk'::text)) = 'number'::text) AND (jsonb_typeof((context -> 'actorId'::text)) = 'string'::text) AND ((context ->> 'planRevision'::text) ~ '^[1-9][0-9]{0,8}$'::text) AND ((context ->> 'chunk'::text) ~ '^[1-9][0-9]{0,8}$'::text) AND ((context ->> 'actorId'::text) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text) AND (regexp_replace(idempotency_key, '/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'::text, ''::text) = ((((((('workflow-chunk/'::text || subject_type) || '/'::text) || subject_id) || '/'::text) || (context ->> 'planRevision'::text)) || '/'::text) || (context ->> 'chunk'::text))) AND (strpos((subject_type || subject_id), '/'::text) = 0))$branch$;
BEGIN
  SELECT pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid) INTO STRICT v_rule
    FROM pg_catalog.pg_policy AS p
   WHERE p.polrelid = 'public.workflow_dispatch_requests'::pg_catalog.regclass
     AND p.polname = 'tenant_guard_dispatch_insert_allowlist';

  IF pg_catalog.cardinality(pg_catalog.string_to_array(v_rule, v_branch)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected dispatch insert policy';
  END IF;

  EXECUTE 'ALTER POLICY tenant_guard_dispatch_insert_allowlist ON public.workflow_dispatch_requests WITH CHECK ('
    || pg_catalog.replace(v_rule, v_branch, '') || ')';
END;
$allowlist$;

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL
   AND record_type = 'workflow_chunk_leases'
   AND field_key = 'actor_id';

ALTER TABLE public.workflow_chunk_leases DROP COLUMN actor_id;

NOTIFY pgrst, 'reload schema';
COMMIT;
