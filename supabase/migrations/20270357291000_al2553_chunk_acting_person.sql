-- EXPAND-EXCEPTION: The REVOKE on the two functions clears default grants of functions this file creates. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. claim_workflow_chunk and complete_workflow_chunk are replaced with their signatures, owners and grants, and a request that names no person is claimed and completed as before. The ALTER POLICY adds one OR branch and keeps every existing one. issue=AL-2553
-- LOCK-REVIEWED: issue=AL-2553 The DO block reads the stored insert rule of workflow_dispatch_requests and runs one ALTER POLICY on it, which adds an OR branch. That locks the table until this file commits, waits at most five seconds for it, scans no row and rewrites none. The new CHECK on workflow_chunk_leases is validated in place: no job uses chunk leases yet, so the table is empty until the first one does, and a row from before this file has no actor_id and passes.
-- AL-2553: a long job acts only for the person its stored request names.
--
-- 1. public.workflow_chunk_leases.actor_id: the person a completed
--    chunk was written for, as an identifier only. NULL means "not recorded":
--    a chunk that is not complete, a job that acts for nobody, or a completion
--    from before this file. No row is rewritten.
-- 2. tenant_guard.complete_workflow_chunk, with its signature, owner and grants
--    unchanged, takes the person from the stored dispatch request (actorId in
--    its context), never from the caller, and writes it with the first result.
--    Only the request that holds the lease completes the chunk. A replay
--    changes nothing. The request of the next chunk names the same person.
-- 3. The guard's insert rule on the ledger admits a chunk request that also
--    names the acting person: exactly one more context key, a UUID. Its
--    idempotency key is the plain key, or the plain key and one UUID: a resume.
-- 4. pause_workflow_chunk, a worker entry point with the same anchor as the
--    lease commands: the job cannot tell yet whether it may go on. It makes no
--    lease row, ends a lease only the caller holds, sets the time at which the
--    recovery scan sends the request again, and gives back the send it used, so
--    a long pause never makes the request a dead letter. A completed chunk, a
--    dead letter, a stopped request and a chunk another token holds are left
--    alone.
-- 5. tenant_guard.claim_workflow_chunk, with its signature, owner and grants
--    unchanged, keeps a resumed job going. When a resume request finds its
--    chunk completed, and the request queued for the next chunk names another
--    person, waits no more or is a dead letter, the same transaction queues one
--    for the person of the resume request, unless that request is a dead letter
--    itself. A stop now takes its request out of
--    the recovery scan also while another request holds the chunk, whose lease
--    it leaves alone; only a live lease of an earlier attempt of the same
--    request keeps it there. Every other claim answers as before.
--
-- Locks: ALTER POLICY takes ACCESS EXCLUSIVE on the ledger and ALTER TABLE on
-- the lease table until COMMIT. Each lock waits at most five seconds.
--
-- Recovery. A second run stops at ADD COLUMN (42701) and changes nothing. This
-- file has committed when this read-only check is true:
--   SELECT EXISTS (SELECT FROM pg_catalog.pg_attribute
--     WHERE attrelid = 'public.workflow_chunk_leases'::regclass
--       AND attname = 'actor_id');
-- Down: rollback_20270357291000_al2553_chunk_acting_person.sql, only while no
-- chunk records a person. After the first, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.workflow_chunk_leases
  ADD COLUMN actor_id uuid,
  ADD CONSTRAINT workflow_chunk_leases_actor_check
    CHECK (actor_id IS NULL OR status = 'completed');

COMMENT ON COLUMN public.workflow_chunk_leases.actor_id IS
  'The person this completed chunk was written for, from its stored request (AL-2553). NULL: not recorded.';

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'workflow_chunk_leases', 'actor_id', surfaces.surface, false, false, false,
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
      AND pg_catalog.regexp_replace(idempotency_key,
        '/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$', '')
        = 'workflow-chunk/' || subject_type || '/' || subject_id
        || '/' || (context ->> 'planRevision') || '/' || (context ->> 'chunk')
      AND pg_catalog.strpos(subject_type || subject_id, '/') = 0
    ))$rule$;
END;
$allowlist$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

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
  v_key text;
  v_next public.workflow_dispatch_requests%ROWTYPE;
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
    END IF;

    -- Only an earlier attempt of this request keeps it in the recovery scan.
    -- A chunk that another request holds is no reason to wake this one again.
    IF NOT (v_held_elsewhere AND v_lease.dispatch_request_id = p_dispatch_request_id) THEN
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
    v_key := 'workflow-chunk/' || v_request.subject_type || '/' || v_request.subject_id
      || '/' || v_revision::text || '/';

    SELECT n.* INTO v_next
      FROM public.workflow_dispatch_requests AS n
     WHERE n.tenant_id = p_tenant_id
       AND n.idempotency_key = v_key || (v_chunk + 1)::text;

    -- A resumed job goes on for the person of its own request. The request that
    -- the completion queued serves only while it names that person and waits.
    -- A resume that was given up starts nothing.
    IF v_next.id IS NOT NULL
       AND v_request.status <> 'dead_letter'
       AND v_request.context ? 'actorId'
       AND pg_catalog.starts_with(v_request.idempotency_key, v_key || v_chunk::text || '/')
       AND pg_catalog.substr(v_request.idempotency_key,
             pg_catalog.length(v_key || v_chunk::text || '/') + 1)
           ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       AND (v_next.lease_expires_at IS NULL
            OR v_next.status = 'dead_letter'
            OR v_next.context -> 'actorId' IS DISTINCT FROM v_request.context -> 'actorId') THEN
      v_key := v_next.idempotency_key || '/' || p_dispatch_request_id::text;

      INSERT INTO public.workflow_dispatch_requests
        (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context)
      VALUES
        (p_tenant_id, v_request.product_area, v_request.workflow_name,
         v_request.subject_type, v_request.subject_id, v_key,
         pg_catalog.jsonb_build_object(
           'planRevision', v_revision, 'chunk', v_chunk + 1,
           'actorId', v_request.context -> 'actorId'))
      ON CONFLICT (tenant_id, idempotency_key) DO NOTHING;

      SELECT n.* INTO STRICT v_next
        FROM public.workflow_dispatch_requests AS n
       WHERE n.tenant_id = p_tenant_id
         AND n.idempotency_key = v_key;
    END IF;

    UPDATE public.workflow_dispatch_requests AS r
       SET lease_expires_at = NULL
     WHERE r.id = p_dispatch_request_id
       AND r.tenant_id = p_tenant_id
       AND r.lease_expires_at IS NOT NULL;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'completed',
      'tenant_id', tenant_guard.current_tenant_id(),
      'result', v_lease.result,
      'next_request', CASE WHEN v_next.id IS NOT NULL THEN pg_catalog.to_jsonb(v_next) END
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
           completed_at = v_now,
           actor_id = (v_request.context ->> 'actorId')::uuid
     WHERE l.tenant_id = p_tenant_id
       AND l.subject_type = v_lease.subject_type
       AND l.subject_id = v_lease.subject_id
       AND l.plan_revision = v_lease.plan_revision
       AND l.chunk_key = v_lease.chunk_key
       AND l.dispatch_request_id = p_dispatch_request_id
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
       AND r.tenant_id = p_tenant_id
       AND r.lease_expires_at IS NOT NULL;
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
