-- EXPAND-EXCEPTION: The REVOKE on the table and the functions clears default grants of objects this file creates. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. The ALTER POLICY adds one OR branch and keeps every existing one. issue=AL-2547
-- AL-2547: one reusable lease for the chunks of a long workflow job.
--
-- 1. public.workflow_chunk_leases: one row for each chunk of one plan revision
--    of one record. It holds the fencing token, the lease expiry, the status,
--    the semantic key (record, plan revision, chunk) and the completion result.
--    A row is never deleted here, so a token never starts again.
-- 2. tenant_guard.claim_workflow_chunk, renew_workflow_chunk and
--    complete_workflow_chunk, each with a public wrapper: the only way to the
--    table. All three are worker entry points. Their anchor is the stored
--    dispatch request, which also names the record, the plan revision and the
--    chunk, so a caller cannot name another chunk. p_expected_tenant_id is an
--    expectation only: another organization's request answers unknown_anchor.
--    - claim: takes a chunk that is new, expired, or held by the token the
--      caller names, and raises the token by one. A completed chunk answers
--      its stored result. A live lease answers not_acquired and writes nothing
--      to it. With p_recovery_limit the call comes from the recovery scan: it
--      counts one hand-over on the request, and at the limit it moves the
--      request to dead_letter instead (abandoned).
--    - renew: extends the lease of the current token, and never shortens it.
--    - complete: stores the result once. In the same transaction it queues the
--      request of the next chunk when p_has_next is true. A completed chunk
--      answers its first result (replayed), whatever the token.
--    Renew and complete raise 55000 (workflow_chunk_lease_lost) when the token
--    is old or the lease has expired, so a caller that completes in its own
--    transaction loses its writes too. Such a caller completes first and
--    writes only when the answer is completed, not replayed.
--    Each command locks the request, then the lease, and reads the clock of
--    the database once both locks are held.
-- 3. public.workflow_dispatch_requests.lease_expires_at follows the lease that
--    the request holds, so the recovery scan finds lost chunks on the ledger.
--    The column exists; no code used it for a dispatched request.
--    20270350051000 adds the index for that read.
-- 4. The guard's insert rule on the ledger admits one more kind of request:
--    a pending 'workflows/chunk.requested' with its own key and only the plan
--    revision and the chunk in its context.
--
-- workflow_work_claims and its two functions are unchanged. No row is
-- rewritten and no job uses the lease yet.
--
-- Locks: the foreign keys take SHARE ROW EXCLUSIVE on public.tenants and
-- public.workflow_dispatch_requests, without a scan of either, because the
-- referencing table is new and empty. ALTER POLICY takes ACCESS EXCLUSIVE on
-- the ledger until COMMIT. Each lock waits at most five seconds.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regclass('public.workflow_chunk_leases') IS NOT NULL;
-- Down: rollback_20270350050000_al2547_chunk_lease.sql, only while the table is
-- empty. After the first row, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE public.workflow_chunk_leases (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  subject_type text NOT NULL CHECK (pg_catalog.char_length(subject_type) BETWEEN 1 AND 64),
  subject_id text NOT NULL CHECK (pg_catalog.char_length(subject_id) BETWEEN 1 AND 128),
  plan_revision integer NOT NULL CHECK (plan_revision > 0),
  chunk_key integer NOT NULL CHECK (chunk_key > 0),
  idempotency_key text NOT NULL GENERATED ALWAYS AS (
    subject_type || '/' || subject_id || '/' || plan_revision::text || '/' || chunk_key::text
  ) STORED,
  dispatch_request_id uuid NOT NULL,
  fencing_token bigint NOT NULL CHECK (fencing_token > 0),
  status text NOT NULL CHECK (status IN ('leased', 'completed')),
  lease_expires_at timestamptz,
  result jsonb CHECK (
    pg_catalog.jsonb_typeof(result) = 'object'
    AND pg_catalog.octet_length(result::text) <= 8192
  ),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (tenant_id, subject_type, subject_id, plan_revision, chunk_key),
  CONSTRAINT workflow_chunk_leases_dispatch_request_fkey
    FOREIGN KEY (tenant_id, dispatch_request_id)
    REFERENCES public.workflow_dispatch_requests (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT workflow_chunk_leases_state_check CHECK (
    (status = 'leased' AND lease_expires_at IS NOT NULL
      AND result IS NULL AND completed_at IS NULL)
    OR (status = 'completed' AND lease_expires_at IS NULL
      AND result IS NOT NULL AND completed_at IS NOT NULL)
  )
);

CREATE INDEX workflow_chunk_leases_dispatch_request_idx
  ON public.workflow_chunk_leases (tenant_id, dispatch_request_id);

COMMENT ON TABLE public.workflow_chunk_leases IS
  'One lease for each chunk of a long workflow job, with its fencing token and first completion result (AL-2547). Reached only through claim_workflow_chunk, renew_workflow_chunk and complete_workflow_chunk.';
COMMENT ON COLUMN public.workflow_chunk_leases.result IS
  'Identifiers and counts only, never content.';

ALTER TABLE public.workflow_chunk_leases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_chunk_leases FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.workflow_chunk_leases
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.workflow_chunk_leases TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.workflow_chunk_leases
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'workflow_chunk_leases', field.field_key, surfaces.surface, false, false, false,
       field.sensitivity_category::public.field_sensitivity_category
  FROM (VALUES
    ('tenant_id', 'internal'),
    ('subject_type', 'internal'),
    ('subject_id', 'internal'),
    ('plan_revision', 'internal'),
    ('chunk_key', 'internal'),
    ('idempotency_key', 'internal'),
    ('dispatch_request_id', 'internal'),
    ('fencing_token', 'internal'),
    ('status', 'care'),
    ('lease_expires_at', 'internal'),
    ('result', 'internal'),
    ('completed_at', 'financial'),
    ('created_at', 'internal')
  ) AS field (field_key, sensitivity_category)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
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
        'planRevision', context -> 'planRevision', 'chunk', context -> 'chunk')
      AND pg_catalog.jsonb_typeof(context -> 'planRevision') = 'number'
      AND pg_catalog.jsonb_typeof(context -> 'chunk') = 'number'
      AND (context ->> 'planRevision') ~ '^[1-9][0-9]{0,8}$'
      AND (context ->> 'chunk') ~ '^[1-9][0-9]{0,8}$'
      AND idempotency_key = 'workflow-chunk/' || subject_type || '/' || subject_id
        || '/' || (context ->> 'planRevision') || '/' || (context ->> 'chunk')
    ))$rule$;
END;
$allowlist$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

CREATE FUNCTION tenant_guard.claim_workflow_chunk(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_lease_seconds integer,
  p_held_token bigint DEFAULT NULL,
  p_recovery_limit integer DEFAULT NULL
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
  v_existing boolean;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF (p_lease_seconds BETWEEN 1 AND 86400) IS NOT TRUE OR p_recovery_limit < 1 THEN
    RAISE EXCEPTION 'A chunk lease lasts 1 to 86400 seconds and a recovery limit is at least 1'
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

  INSERT INTO public.workflow_chunk_leases AS l
    (tenant_id, subject_type, subject_id, plan_revision, chunk_key,
     dispatch_request_id, fencing_token, status, lease_expires_at)
  VALUES
    (p_tenant_id, v_request.subject_type, v_request.subject_id, v_revision, v_chunk,
     p_dispatch_request_id, 1, 'leased',
     pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => p_lease_seconds))
  ON CONFLICT (tenant_id, subject_type, subject_id, plan_revision, chunk_key) DO NOTHING
  RETURNING l.* INTO v_lease;

  v_existing := NOT FOUND;

  IF v_existing THEN
    SELECT l.* INTO STRICT v_lease
      FROM public.workflow_chunk_leases AS l
     WHERE l.tenant_id = p_tenant_id
       AND l.subject_type = v_request.subject_type
       AND l.subject_id = v_request.subject_id
       AND l.plan_revision = v_revision
       AND l.chunk_key = v_chunk
       FOR UPDATE OF l;
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF v_existing AND v_lease.status = 'completed' THEN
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

  IF v_existing AND v_lease.lease_expires_at > v_now
     AND v_lease.fencing_token IS DISTINCT FROM p_held_token THEN
    IF v_lease.dispatch_request_id <> p_dispatch_request_id THEN
      UPDATE public.workflow_dispatch_requests AS r
         SET lease_expires_at = NULL
       WHERE r.id = p_dispatch_request_id
         AND r.tenant_id = p_tenant_id
         AND r.lease_expires_at IS NOT NULL;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'not_acquired',
      'tenant_id', tenant_guard.current_tenant_id(),
      'retry_after_seconds',
      pg_catalog.ceil(EXTRACT(EPOCH FROM v_lease.lease_expires_at - v_now))::integer
    );
  END IF;

  IF v_request.dispatch_attempts >= p_recovery_limit THEN
    IF NOT v_existing THEN
      RAISE EXCEPTION 'Only a lost chunk is given up' USING ERRCODE = '22023';
    END IF;

    UPDATE public.workflow_dispatch_requests AS r
       SET status = 'dead_letter',
           dead_letter_at = v_now,
           lease_expires_at = NULL,
           last_error_code = 'workflow_chunk_abandoned',
           last_error_message = NULL
     WHERE r.id = p_dispatch_request_id
       AND r.tenant_id = p_tenant_id;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'abandoned',
      'tenant_id', tenant_guard.current_tenant_id()
    );
  END IF;

  IF v_existing THEN
    UPDATE public.workflow_chunk_leases AS l
       SET fencing_token = l.fencing_token + 1,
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
    'lease_expires_at', v_lease.lease_expires_at
  );
END;
$$;

CREATE FUNCTION tenant_guard.renew_workflow_chunk(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_lease_seconds integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_expires timestamptz;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF (p_lease_seconds BETWEEN 1 AND 86400) IS NOT TRUE THEN
    RAISE EXCEPTION 'A chunk lease lasts 1 to 86400 seconds' USING ERRCODE = '22023';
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

  PERFORM 1
     FROM public.workflow_chunk_leases AS l
    WHERE l.tenant_id = p_tenant_id
      AND l.subject_type = v_request.subject_type
      AND l.subject_id = v_request.subject_id
      AND l.plan_revision = (v_request.context ->> 'planRevision')::integer
      AND l.chunk_key = (v_request.context ->> 'chunk')::integer
      FOR UPDATE OF l;

  UPDATE public.workflow_chunk_leases AS l
     SET lease_expires_at = GREATEST(
           l.lease_expires_at,
           pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => p_lease_seconds)
         )
   WHERE l.tenant_id = p_tenant_id
     AND l.subject_type = v_request.subject_type
     AND l.subject_id = v_request.subject_id
     AND l.plan_revision = (v_request.context ->> 'planRevision')::integer
     AND l.chunk_key = (v_request.context ->> 'chunk')::integer
     AND l.status = 'leased'
     AND l.fencing_token = p_fencing_token
     AND l.lease_expires_at > pg_catalog.clock_timestamp()
  RETURNING l.lease_expires_at INTO v_expires;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;

  UPDATE public.workflow_dispatch_requests AS r
     SET lease_expires_at = v_expires
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'renewed',
    'tenant_id', tenant_guard.current_tenant_id(),
    'lease_expires_at', v_expires
  );
END;
$$;

CREATE FUNCTION tenant_guard.complete_workflow_chunk(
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

  IF v_lease.status = 'completed' THEN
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

CREATE FUNCTION public.claim_workflow_chunk(
  p_expected_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_lease_seconds integer,
  p_held_token bigint DEFAULT NULL,
  p_recovery_limit integer DEFAULT NULL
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

  RETURN tenant_guard.claim_workflow_chunk(
    v_tenant, p_dispatch_request_id, p_lease_seconds, p_held_token, p_recovery_limit);
END;
$$;

CREATE FUNCTION public.renew_workflow_chunk(
  p_expected_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_lease_seconds integer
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

  RETURN tenant_guard.renew_workflow_chunk(
    v_tenant, p_dispatch_request_id, p_fencing_token, p_lease_seconds);
END;
$$;

CREATE FUNCTION public.complete_workflow_chunk(
  p_expected_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_result jsonb,
  p_has_next boolean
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

  RETURN tenant_guard.complete_workflow_chunk(
    v_tenant, p_dispatch_request_id, p_fencing_token, p_result, p_has_next);
END;
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.claim_workflow_chunk(uuid, uuid, integer, bigint, integer),
  tenant_guard.renew_workflow_chunk(uuid, uuid, bigint, integer),
  tenant_guard.complete_workflow_chunk(uuid, uuid, bigint, jsonb, boolean),
  public.claim_workflow_chunk(uuid, uuid, integer, bigint, integer),
  public.renew_workflow_chunk(uuid, uuid, bigint, integer),
  public.complete_workflow_chunk(uuid, uuid, bigint, jsonb, boolean)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  tenant_guard.claim_workflow_chunk(uuid, uuid, integer, bigint, integer),
  tenant_guard.renew_workflow_chunk(uuid, uuid, bigint, integer),
  tenant_guard.complete_workflow_chunk(uuid, uuid, bigint, jsonb, boolean),
  public.claim_workflow_chunk(uuid, uuid, integer, bigint, integer),
  public.renew_workflow_chunk(uuid, uuid, bigint, integer),
  public.complete_workflow_chunk(uuid, uuid, bigint, jsonb, boolean)
  TO service_role;

ALTER FUNCTION tenant_guard.claim_workflow_chunk(uuid, uuid, integer, bigint, integer)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.renew_workflow_chunk(uuid, uuid, bigint, integer)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.complete_workflow_chunk(uuid, uuid, bigint, jsonb, boolean)
  OWNER TO tenant_guard;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';
COMMIT;
