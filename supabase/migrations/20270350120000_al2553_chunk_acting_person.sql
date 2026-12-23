-- EXPAND-EXCEPTION: The REVOKE on the two functions clears default grants of functions this file creates. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. complete_workflow_chunk is replaced with its signature, owner and grants, and a request that names no person completes as before. The ALTER POLICY adds one OR branch and keeps every existing one. issue=AL-2553
-- LOCK-REVIEWED: issue=AL-2553 The DO block reads the stored insert rule of workflow_dispatch_requests and runs one ALTER POLICY on it, which adds an OR branch. That locks the table until this file commits, waits at most five seconds for it, scans no row and rewrites none.
-- AL-2553: a long job acts only for the person its stored request names.
--
-- 1. public.workflow_chunk_leases.acting_person_id: the person a completed
--    chunk was written for, as an identifier only. NULL means "not recorded":
--    a chunk that is not complete, a job that acts for nobody, or a completion
--    from before this file. No row is rewritten.
-- 2. tenant_guard.complete_workflow_chunk, with its signature, owner and grants
--    unchanged, takes the person from the stored dispatch request (actorId in
--    its context), never from the caller, and writes it with the first result.
--    A replay changes nothing. The request of the next chunk names the same
--    person.
-- 3. The guard's insert rule on the ledger admits a chunk request that also
--    names the acting person: exactly one more key, a UUID.
-- 4. pause_workflow_chunk, a worker entry point with the same anchor as the
--    lease commands: the job cannot tell yet whether it may go on. It makes no
--    lease row, ends a lease only the caller holds, sets the time at which the
--    recovery scan sends the request again, and gives back the send it used, so
--    a long pause never makes the request a dead letter. A completed chunk, a
--    dead letter and a chunk another token holds are left alone.
--
-- Locks: ALTER POLICY takes ACCESS EXCLUSIVE on the ledger and ALTER TABLE on
-- the lease table until COMMIT. Each lock waits at most five seconds.
--
-- Recovery. A second run stops at ADD COLUMN (42701) and changes nothing. This
-- file has committed when this read-only check is true:
--   SELECT EXISTS (SELECT FROM pg_catalog.pg_attribute
--     WHERE attrelid = 'public.workflow_chunk_leases'::regclass
--       AND attname = 'acting_person_id');
-- Down: rollback_20270350120000_al2553_chunk_acting_person.sql, only while no
-- chunk records a person. After the first, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.workflow_chunk_leases
  ADD COLUMN acting_person_id uuid,
  ADD CONSTRAINT workflow_chunk_leases_acting_person_check
    CHECK (acting_person_id IS NULL OR status = 'completed');

COMMENT ON COLUMN public.workflow_chunk_leases.acting_person_id IS
  'The person this completed chunk was written for, from its stored request (AL-2553). NULL: not recorded.';

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'workflow_chunk_leases', 'acting_person_id', surfaces.surface, false, false, false,
       'internal'::public.field_sensitivity_category
  FROM pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

DO $allowlist$
DECLARE
  v_rule text;
BEGIN
  SELECT pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid) INTO STRICT v_rule
    FROM pg_catalog.pg_policy AS p
   WHERE p.polrelid = 'public.workflow_dispatch_requests'::pg_catalog.regclass
     AND p.polname = 'tenant_guard_dispatch_insert_allowlist';

  EXECUTE 'ALTER POLICY tenant_guard_dispatch_insert_allowlist ON public.workflow_dispatch_requests WITH CHECK ('
    || v_rule || $rule$ OR (
      workflow_name = 'workflows/chunk.requested'
      AND status = 'pending'
      AND dispatch_attempts = 0
      AND context = pg_catalog.jsonb_build_object(
        'planRevision', context -> 'planRevision', 'chunk', context -> 'chunk',
        'actorId', context -> 'actorId')
      AND pg_catalog.jsonb_typeof(context -> 'planRevision') = 'number'
      AND pg_catalog.jsonb_typeof(context -> 'chunk') = 'number'
      AND pg_catalog.jsonb_typeof(context -> 'actorId') = 'string'
      AND (context ->> 'planRevision') ~ '^[1-9][0-9]{0,8}$'
      AND (context ->> 'chunk') ~ '^[1-9][0-9]{0,8}$'
      AND (context ->> 'actorId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND idempotency_key = 'workflow-chunk/' || subject_type || '/' || subject_id
        || '/' || (context ->> 'planRevision') || '/' || (context ->> 'chunk')
      AND pg_catalog.strpos(subject_type || subject_id, '/') = 0
    ))$rule$;
END;
$allowlist$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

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
           completed_at = v_now,
           acting_person_id = (v_request.context ->> 'actorId')::uuid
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
         pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
           'planRevision', v_lease.plan_revision, 'chunk', v_lease.chunk_key + 1,
           'actorId', v_request.context -> 'actorId')))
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

CREATE FUNCTION tenant_guard.pause_workflow_chunk(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_held_token bigint,
  p_pause_seconds integer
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
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF (p_pause_seconds BETWEEN 1 AND 86400) IS NOT TRUE THEN
    RAISE EXCEPTION 'A chunk pause lasts 1 to 86400 seconds' USING ERRCODE = '22023';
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

  IF v_request.status <> 'dead_letter'
     AND v_lease.status IS DISTINCT FROM 'completed'
     AND NOT (COALESCE(v_lease.lease_expires_at > v_now, false)
              AND v_lease.fencing_token IS DISTINCT FROM p_held_token) THEN
    UPDATE public.workflow_chunk_leases AS l
       SET lease_expires_at = v_now
     WHERE l.tenant_id = p_tenant_id
       AND l.subject_type = v_lease.subject_type
       AND l.subject_id = v_lease.subject_id
       AND l.plan_revision = v_lease.plan_revision
       AND l.chunk_key = v_lease.chunk_key
       AND l.lease_expires_at > v_now;

    UPDATE public.workflow_dispatch_requests AS r
       SET lease_expires_at = v_now + pg_catalog.make_interval(secs => p_pause_seconds),
           dispatch_attempts = GREATEST(r.dispatch_attempts - 1, 0)
     WHERE r.id = p_dispatch_request_id
       AND r.tenant_id = p_tenant_id;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'paused',
    'tenant_id', tenant_guard.current_tenant_id()
  );
END;
$$;

CREATE FUNCTION public.pause_workflow_chunk(
  p_expected_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_held_token bigint,
  p_pause_seconds integer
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
   WHERE r.tenant_id = p_expected_tenant_id AND r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.pause_workflow_chunk(
    v_tenant, p_dispatch_request_id, p_held_token, p_pause_seconds);
END;
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.pause_workflow_chunk(uuid, uuid, bigint, integer),
  public.pause_workflow_chunk(uuid, uuid, bigint, integer)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  tenant_guard.pause_workflow_chunk(uuid, uuid, bigint, integer),
  public.pause_workflow_chunk(uuid, uuid, bigint, integer)
  TO service_role;

ALTER FUNCTION tenant_guard.pause_workflow_chunk(uuid, uuid, bigint, integer)
  OWNER TO tenant_guard;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';
COMMIT;
