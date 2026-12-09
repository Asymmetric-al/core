-- AL-2973 (#3013): the live dispatch ledger records each outcome in one SQL
-- command — whether the executor answered a send or envelope validation
-- rejected a request before any send — so every outcome it records is counted
-- exactly once.
--
-- Until now packages/api/src/workflows/ledger.ts read a request, sent it, and
-- wrote dispatch_attempts = (the count it had read) + 1 from TypeScript. Two
-- senders on one request could each write the same count, and the retry loop
-- that guarded against it still left an attempt uncounted after five lost
-- writes, so the recovery scan's budget allowed one more send (#3013).
--
-- 1. tenant_guard.record_workflow_dispatch_outcome(tenant, request, ...)
--    enters the request's organization as a worker, locks the request row
--    (FOR NO KEY UPDATE), and in that one transaction counts the attempt and
--    writes the outcome:
--      accepted: status 'dispatched', the event ids, dispatched_at, and no
--        error, on a request that is pending, failed or dead_letter;
--      refused: status 'failed', the error code and message, and
--        next_attempt_at = now + backoff seconds x the new count, on a
--        request that is pending or failed.
--    A request in any other status is returned as found and nothing is
--    written: a delivered request is never moved, a refusal never moves a
--    dead-lettered one, and neither outcome writes a request a lease holds
--    ('processing', written only by the lease commands of 20261123030300,
--    which nothing calls while this ledger runs; #2776, #3010).
--    It answers {outcome: 'recorded' | 'unchanged', request: the row,
--    tenant_id}. It waits on that one row and on nothing else, and the rule
--    above is applied to the row as it stands once the lock is held, so what
--    another writer did to its status or count meanwhile is never an error. A
--    request deleted meanwhile is refused 42501, as the lane's other commands
--    refuse it.
--    dispatched_at and next_attempt_at are read from the database clock once
--    the lock is held. updated_at stays the table trigger's: the start of the
--    transaction, which can be earlier by the time spent waiting.
--    An outcome is refused 22023 before the row is read when it is neither
--    accepted nor refused; when p_attempt_already_counted is NULL; when it is
--    accepted with an error, with a backoff, or with event ids that are not
--    one flat list without a null; and when it is refused with an event id,
--    with no error code (a blank one is none), or with a backoff outside 0 to
--    86400 seconds. When p_attempt_already_counted is TRUE (used after an
--    inbound-resume start fence already incremented dispatch_attempts), the
--    command keeps the stored dispatch_attempts instead of counting twice and
--    refuses 22023 if no attempt has been recorded yet. Outside READ COMMITTED
--    the command refuses 25001, as the lane's other locking commands do.
-- 2. public.record_workflow_dispatch_outcome(request, ...), the worker
--    wrapper: one read of the request's organization, unknown_anchor when
--    there is none.
-- 3. The guard's UPDATE on public.workflow_dispatch_requests, table-wide since
--    20261123030300, becomes the ten columns a ledger command writes. This is
--    the first command that runs on that grant from application code; no guard
--    command can now move a request to another organization or change its
--    key, subject or context. The three ledger commands of 20261123030300
--    write only these columns.
--
-- Locks: none on a table that blocks a read or a write. REVOKE and GRANT change
-- the catalog entries of public.workflow_dispatch_requests and of its columns;
-- CREATE FUNCTION takes each function's object lock; the schema and function
-- grants take their catalog rows. lock_timeout = '5s' stops a run rather than
-- let it queue behind live traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at CREATE FUNCTION tenant_guard.record_workflow_dispatch_outcome (42723,
-- function already exists), rolling back and changing nothing. This file has
-- committed when this read-only check is true (false, never an error, before
-- it has):
--   SELECT to_regprocedure('public.record_workflow_dispatch_outcome(uuid, boolean, text[], text, text, integer, boolean)') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20270130010000.
--
-- Down, an operator's last resort, only after the build that calls the command
-- is rolled back (the build before it writes the table directly as
-- service_role and needs neither function). Requests keep the counts and
-- statuses the command wrote. The REVOKE comes first because a table-wide
-- GRANT leaves the ten column grants in place, and the release's schema
-- fingerprint reads them. The full Down:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION public.record_workflow_dispatch_outcome(uuid, boolean, text[], text, text, integer, boolean);
--   SET LOCAL ROLE tenant_guard;
--   DROP FUNCTION tenant_guard.record_workflow_dispatch_outcome(uuid, uuid, boolean, text[], text, text, integer, boolean);
--   RESET ROLE;
--   REVOKE UPDATE ON TABLE public.workflow_dispatch_requests FROM tenant_guard;
--   GRANT UPDATE ON TABLE public.workflow_dispatch_requests TO tenant_guard;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

REVOKE UPDATE ON TABLE public.workflow_dispatch_requests FROM tenant_guard;
GRANT UPDATE (
  status,
  dispatch_attempts,
  next_attempt_at,
  lease_expires_at,
  last_error_code,
  last_error_message,
  event_ids,
  dispatched_at,
  dead_letter_at,
  updated_at
) ON TABLE public.workflow_dispatch_requests TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

CREATE FUNCTION tenant_guard.record_workflow_dispatch_outcome(
  p_tenant_id UUID,
  p_request_id UUID,
  p_dispatched BOOLEAN,
  p_event_ids TEXT[],
  p_error_code TEXT,
  p_error_message TEXT,
  p_retry_backoff_seconds INTEGER,
  p_attempt_already_counted BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_req public.workflow_dispatch_requests%ROWTYPE;
  v_now TIMESTAMPTZ;
  v_attempts INTEGER;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'A dispatch outcome is recorded only at READ COMMITTED.';
  END IF;

  IF p_dispatched IS NULL THEN
    RAISE EXCEPTION 'A dispatch outcome is accepted or refused' USING ERRCODE = '22023';
  END IF;

  IF p_attempt_already_counted IS NULL THEN
    RAISE EXCEPTION 'Attempt counted flag must be true or false' USING ERRCODE = '22023';
  END IF;

  IF p_dispatched THEN
    IF p_error_code IS NOT NULL OR p_error_message IS NOT NULL THEN
      RAISE EXCEPTION 'An accepted dispatch carries no error' USING ERRCODE = '22023';
    END IF;
    IF p_retry_backoff_seconds IS NOT NULL THEN
      RAISE EXCEPTION 'An accepted dispatch carries no retry backoff' USING ERRCODE = '22023';
    END IF;
    IF pg_catalog.array_ndims(p_event_ids) > 1 THEN
      RAISE EXCEPTION 'Event ids are one flat list without a null' USING ERRCODE = '22023';
    END IF;
    IF pg_catalog.array_position(p_event_ids, NULL::TEXT) IS NOT NULL THEN
      RAISE EXCEPTION 'Event ids are one flat list without a null' USING ERRCODE = '22023';
    END IF;
  ELSE
    IF pg_catalog.cardinality(p_event_ids) > 0 THEN
      RAISE EXCEPTION 'A refused dispatch carries no event ids' USING ERRCODE = '22023';
    END IF;
    IF p_error_code IS NULL
       OR pg_catalog.btrim(p_error_code, E' \t\n\r\f\x0B') = '' THEN
      RAISE EXCEPTION 'A refused dispatch names its error code' USING ERRCODE = '22023';
    END IF;
    IF p_retry_backoff_seconds IS NULL
       OR p_retry_backoff_seconds < 0
       OR p_retry_backoff_seconds > 86400 THEN
      RAISE EXCEPTION 'Retry backoff seconds must be between 0 and 86400' USING ERRCODE = '22023';
    END IF;
  END IF;

  SELECT r.*
    INTO v_req
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_request_id
     AND r.tenant_id = p_tenant_id
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: workflow dispatch request not found in entered tenant'
      USING ERRCODE = '42501';
  END IF;

  IF v_req.status NOT IN ('pending', 'failed')
     AND NOT (p_dispatched AND v_req.status = 'dead_letter') THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'unchanged',
      'request', pg_catalog.to_jsonb(v_req),
      'tenant_id', tenant_guard.current_tenant_id()
    );
  END IF;

  IF p_attempt_already_counted AND v_req.dispatch_attempts < 1 THEN
    RAISE EXCEPTION 'An already-counted dispatch requires a recorded attempt' USING ERRCODE = '22023';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_attempts := CASE
    WHEN p_attempt_already_counted THEN v_req.dispatch_attempts
    ELSE v_req.dispatch_attempts + 1
  END;

  IF p_dispatched THEN
    UPDATE public.workflow_dispatch_requests AS r
       SET status = 'dispatched',
           dispatch_attempts = v_attempts,
           event_ids = COALESCE(p_event_ids, '{}'::TEXT[]),
           dispatched_at = v_now,
           last_error_code = NULL,
           last_error_message = NULL
     WHERE r.id = p_request_id
       AND r.tenant_id = p_tenant_id
    RETURNING r.* INTO v_req;
  ELSE
    UPDATE public.workflow_dispatch_requests AS r
       SET status = 'failed',
           dispatch_attempts = v_attempts,
           last_error_code = p_error_code,
           last_error_message = p_error_message,
           next_attempt_at = v_now + pg_catalog.make_interval(
             secs => (p_retry_backoff_seconds::BIGINT * v_attempts)::DOUBLE PRECISION
           )
     WHERE r.id = p_request_id
       AND r.tenant_id = p_tenant_id
    RETURNING r.* INTO v_req;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'request', pg_catalog.to_jsonb(v_req),
    'tenant_id', tenant_guard.current_tenant_id()
  );
END;
$$;

CREATE FUNCTION public.record_workflow_dispatch_outcome(
  p_request_id UUID,
  p_dispatched BOOLEAN,
  p_event_ids TEXT[],
  p_error_code TEXT,
  p_error_message TEXT,
  p_retry_backoff_seconds INTEGER,
  p_attempt_already_counted BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT r.tenant_id
    INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'unknown_anchor',
      'request_id', p_request_id
    );
  END IF;

  RETURN tenant_guard.record_workflow_dispatch_outcome(
    v_tenant,
    p_request_id,
    p_dispatched,
    p_event_ids,
    p_error_code,
    p_error_message,
    p_retry_backoff_seconds,
    p_attempt_already_counted
  );
END;
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.record_workflow_dispatch_outcome(UUID, UUID, BOOLEAN, TEXT[], TEXT, TEXT, INTEGER, BOOLEAN),
  public.record_workflow_dispatch_outcome(UUID, BOOLEAN, TEXT[], TEXT, TEXT, INTEGER, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  tenant_guard.record_workflow_dispatch_outcome(UUID, UUID, BOOLEAN, TEXT[], TEXT, TEXT, INTEGER, BOOLEAN),
  public.record_workflow_dispatch_outcome(UUID, BOOLEAN, TEXT[], TEXT, TEXT, INTEGER, BOOLEAN)
  TO service_role;

ALTER FUNCTION tenant_guard.record_workflow_dispatch_outcome(UUID, UUID, BOOLEAN, TEXT[], TEXT, TEXT, INTEGER, BOOLEAN)
  OWNER TO tenant_guard;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
