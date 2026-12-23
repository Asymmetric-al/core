-- Rollback of 20270350120000_al2553_chunk_acting_person.sql. Run it only after
-- the build that names an acting person is rolled back.
-- It refuses while a chunk records a person: dropping the column would forget
-- for whom rows were written.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.workflow_chunk_leases IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
  IF EXISTS (SELECT FROM public.workflow_chunk_leases AS l WHERE l.acting_person_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Chunks record an acting person. Keep the column and repair forward.';
  END IF;
END;
$empty$;

DROP FUNCTION public.pause_workflow_chunk(uuid, uuid, bigint, integer);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.pause_workflow_chunk(uuid, uuid, bigint, integer);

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
  v_branch text := $branch$ OR ((workflow_name = 'workflows/chunk.requested'::text) AND (status = 'pending'::text) AND (dispatch_attempts = 0) AND (context = jsonb_build_object('planRevision', (context -> 'planRevision'::text), 'chunk', (context -> 'chunk'::text), 'actorId', (context -> 'actorId'::text))) AND (jsonb_typeof((context -> 'planRevision'::text)) = 'number'::text) AND (jsonb_typeof((context -> 'chunk'::text)) = 'number'::text) AND (jsonb_typeof((context -> 'actorId'::text)) = 'string'::text) AND ((context ->> 'planRevision'::text) ~ '^[1-9][0-9]{0,8}$'::text) AND ((context ->> 'chunk'::text) ~ '^[1-9][0-9]{0,8}$'::text) AND ((context ->> 'actorId'::text) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text) AND (idempotency_key = ((((((('workflow-chunk/'::text || subject_type) || '/'::text) || subject_id) || '/'::text) || (context ->> 'planRevision'::text)) || '/'::text) || (context ->> 'chunk'::text))) AND (strpos((subject_type || subject_id), '/'::text) = 0))$branch$;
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
   AND field_key = 'acting_person_id';

ALTER TABLE public.workflow_chunk_leases DROP COLUMN acting_person_id;

NOTIFY pgrst, 'reload schema';
COMMIT;
