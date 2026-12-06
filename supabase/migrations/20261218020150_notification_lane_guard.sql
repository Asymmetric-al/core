-- AL-2681: the operator-notification lane moves under the tenant guard's
-- worker entry points, whole.
--
-- 1. Four guard commands, each a SECURITY DEFINER owned by tenant_guard with
--    an empty search path. Each enters the record's organization first, then
--    re-reads the record under the guard's own policy with one row lock, and
--    refuses a record that is absent or of another organization alike (42501):
--      tenant_guard.claim_eve_notification_record(tenant, record, lease seconds)
--        tests the whole due rule on the database's clock (the organization's
--        channel enabled and not paused, the attempt due, the delivery
--        deadline not passed, the record pending, retryable or with an ended
--        lease) and leases a due record from that clock; a record not due is
--        answered claimed false and left as it was. A claimed record's answer
--        holds the seconds left to its delivery deadline on that clock, so the
--        worker measures the rest on a monotonic clock of its own and never
--        compares the deadline with its wall clock.
--      tenant_guard.complete_eve_notification_attempt(tenant, record, lease,
--        status, provider message, provider response class, error code, retry
--        delay) and tenant_guard.defer_eve_notification_attempt(tenant,
--        record, lease, delay, provider response class) accept a report only
--        under the record's current lease token while it is sending (55000
--        stale_eve_notification_lease otherwise). A report under the row's
--        own token after its lease ended is accepted while no other claim was
--        made, as before. Completing counts the attempt and writes its
--        attempt row; deferring counts nothing. A delay is whole seconds from
--        1 to 86400 (22023 invalid_eve_notification_delay otherwise) that the
--        database adds to its own clock_timestamp() for the next attempt; a
--        completion with no retry delay leaves the next attempt as it was.
--      tenant_guard.expire_eve_notification_record(tenant, record) removes a
--        record whose retention ended and that no active category hold of its
--        organization covers, with its attempts, and writes one
--        records.expired lifecycle row in its organization holding the
--        record's id, category and times, nothing of its content. After enter
--        and before the row lock it takes the transaction mutex that
--        set_eve_retention_hold takes for a category hold, waiting at most two
--        seconds, so a hold and an expiry cannot cross. It never waits on
--        another transaction's row lock: a record of its organization that
--        another transaction holds, or whose mutex wait runs out, is answered
--        expired false and busy true, unchanged, and is listed again.
--    Each answers with the organization it entered as tenant_id.
-- 2. Four public wrappers of the same names take the record alone, read its
--    organization once, write nothing and forward; a record that does not
--    exist is answered unknown_anchor.
-- 3. Two read-only lists for the worker, with money_due_work's security and
--    grants, each a JSON array of {id, tenant_id}:
--      public.due_eve_notification_records(limit), at most 100, the due rule
--        of item 1 in full;
--      public.expired_eve_notification_records(limit), at most 2000, records
--        whose retention ended and that no active category hold covers.
--    Organizations take turns in both: each organization's oldest record
--    first (oldest attempt, oldest retention end), then each one's second,
--    and so on, so one organization's backlog cannot hold up another's.
-- 4. The four old functions, which took the organization from their caller
--    (or none), are dropped: claim_due_eve_notification_records(uuid,
--    timestamptz, integer, integer), complete_eve_notification_attempt(uuid,
--    uuid, uuid, text, text, text, text, timestamptz),
--    defer_eve_notification_attempt(uuid, uuid, uuid, timestamptz, text) and
--    expire_eve_notification_records(integer).
-- 5. tenant_guard gets the column grants the four commands use and a
--    tenant_guard_isolation policy on the five tables they touch:
--    eve_notification_records, eve_notification_attempts,
--    eve_notification_channel_configs, eve_retention_holds and
--    eve_retention_lifecycle_events.
-- Only service_role executes the ten functions. No grant to service_role,
-- anon or authenticated on any table changes.
--
-- The build before this one calls the four old functions. Between this
-- migration and the deploy of the build that calls the new ones, the
-- notification sweep and the notification step of the retention run fail
-- with PGRST202 and change nothing; a record leased at the moment of the
-- migration is claimed again after its lease ends (120 seconds), as after a
-- crash.
--
-- Locks, observed in pg_locks inside the open transaction just before COMMIT
-- on a replay of the chain: ACCESS EXCLUSIVE on the five tables (CREATE
-- POLICY), held to COMMIT with no row read or written, and on the four
-- dropped functions; nothing else stronger than ACCESS SHARE. The GRANTs
-- rewrite catalog rows only. lock_timeout = '5s' stops a run rather than let
-- it queue behind live traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at its first DROP FUNCTION,
-- public.claim_due_eve_notification_records(uuid, timestamptz, integer,
-- integer) (42883, function does not exist), rolling back and changing
-- nothing. This file has
-- committed when this read-only check is true (false, never an error, before
-- it has):
--   SELECT to_regprocedure('public.due_eve_notification_records(integer)') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261218020150.
--
-- Down, an operator's last resort, only after the build that calls these
-- functions is rolled back. Records, attempts and lifecycle rows written
-- under the guard stay; they are ordinary rows. The full Down:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION public.due_eve_notification_records(integer);
--   DROP FUNCTION public.expired_eve_notification_records(integer);
--   DROP FUNCTION public.claim_eve_notification_record(uuid, integer);
--   DROP FUNCTION public.complete_eve_notification_attempt(uuid, uuid, text, text, text, text, integer);
--   DROP FUNCTION public.defer_eve_notification_attempt(uuid, uuid, integer, text);
--   DROP FUNCTION public.expire_eve_notification_record(uuid);
--   SET LOCAL ROLE tenant_guard;
--   DROP FUNCTION tenant_guard.claim_eve_notification_record(uuid, uuid, integer);
--   DROP FUNCTION tenant_guard.complete_eve_notification_attempt(uuid, uuid, uuid, text, text, text, text, integer);
--   DROP FUNCTION tenant_guard.defer_eve_notification_attempt(uuid, uuid, uuid, integer, text);
--   DROP FUNCTION tenant_guard.expire_eve_notification_record(uuid, uuid);
--   RESET ROLE;
--   DROP POLICY tenant_guard_isolation ON public.eve_notification_records;
--   DROP POLICY tenant_guard_isolation ON public.eve_notification_attempts;
--   DROP POLICY tenant_guard_isolation ON public.eve_notification_channel_configs;
--   DROP POLICY tenant_guard_isolation ON public.eve_retention_holds;
--   DROP POLICY tenant_guard_isolation ON public.eve_retention_lifecycle_events;
--   REVOKE ALL ON TABLE public.eve_notification_records, public.eve_notification_attempts,
--     public.eve_notification_channel_configs, public.eve_retention_holds,
--     public.eve_retention_lifecycle_events FROM tenant_guard;
--   re-run, verbatim, the CREATE OR REPLACE FUNCTION of
--     public.claim_due_eve_notification_records,
--     public.complete_eve_notification_attempt and
--     public.expire_eve_notification_records from 20260718093000 with their
--     REVOKE and GRANT, and the CREATE OR REPLACE FUNCTION of
--     public.defer_eve_notification_attempt from 20261213010000 with its
--     REVOKE and GRANT;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');
--   The four tenant_guard functions are dropped as their owner, tenant_guard,
--   because on a hosted database postgres is not a superuser. After the Down,
--   the five tables return to docs/security/rls-deny-by-default-exceptions.json.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.claim_due_eve_notification_records(UUID, TIMESTAMPTZ, INTEGER, INTEGER);
DROP FUNCTION public.complete_eve_notification_attempt(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ);
DROP FUNCTION public.defer_eve_notification_attempt(UUID, UUID, UUID, TIMESTAMPTZ, TEXT);
DROP FUNCTION public.expire_eve_notification_records(INTEGER);

GRANT SELECT, DELETE ON TABLE public.eve_notification_records TO tenant_guard;
GRANT UPDATE (
  status, attempt_count, next_attempt_at, provider_message_id,
  provider_response_class, last_error_code, lease_token, lease_expires_at,
  updated_at
) ON TABLE public.eve_notification_records TO tenant_guard;
GRANT INSERT (
  tenant_id, notification_id, attempt_number, status, provider_response_class,
  error_code
) ON TABLE public.eve_notification_attempts TO tenant_guard;
GRANT SELECT (tenant_id, channel, enabled, paused)
  ON TABLE public.eve_notification_channel_configs TO tenant_guard;
GRANT SELECT (tenant_id, status, scope_type, target_id)
  ON TABLE public.eve_retention_holds TO tenant_guard;
GRANT INSERT (tenant_id, action, target_type, target_id, detail)
  ON TABLE public.eve_retention_lifecycle_events TO tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON public.eve_notification_records
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation
  ON public.eve_notification_attempts
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation
  ON public.eve_notification_channel_configs
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation
  ON public.eve_retention_holds
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation
  ON public.eve_retention_lifecycle_events
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.claim_eve_notification_record(
  p_tenant_id UUID,
  p_notification_id UUID,
  p_lease_seconds INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_record public.eve_notification_records;
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 900 THEN
    RAISE EXCEPTION 'invalid_eve_notification_lease' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_record
    FROM public.eve_notification_records AS r
   WHERE r.id = p_notification_id
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'claim_eve_notification_record: notification not found'
      USING ERRCODE = '42501';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF NOT COALESCE(
    v_record.next_attempt_at <= v_now
    AND v_record.delivery_expires_at > v_now
    AND (
      v_record.status IN ('pending', 'retryable_failed')
      OR (v_record.status = 'sending' AND v_record.lease_expires_at <= v_now)
    )
    AND EXISTS (
      SELECT 1
        FROM public.eve_notification_channel_configs AS c
       WHERE c.tenant_id = v_record.tenant_id
         AND c.channel = v_record.channel
         AND c.enabled
         AND NOT c.paused
    ),
    FALSE
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'notification_id', p_notification_id,
      'claimed', FALSE
    );
  END IF;

  UPDATE public.eve_notification_records AS r
     SET status = 'sending',
         lease_token = pg_catalog.gen_random_uuid(),
         lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
         updated_at = pg_catalog.now()
   WHERE r.id = p_notification_id
  RETURNING r.* INTO v_record;

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'notification_id', p_notification_id,
    'claimed', TRUE,
    'delivery_seconds_left', EXTRACT(EPOCH FROM v_record.delivery_expires_at - v_now),
    'record', pg_catalog.to_jsonb(v_record)
  );
END;
$$;

CREATE FUNCTION tenant_guard.complete_eve_notification_attempt(
  p_tenant_id UUID,
  p_notification_id UUID,
  p_lease_token UUID,
  p_status TEXT,
  p_provider_message_id TEXT,
  p_provider_response_class TEXT,
  p_error_code TEXT,
  p_retry_delay_seconds INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_record public.eve_notification_records;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_status IS NULL OR p_status NOT IN (
    'suppressed', 'delivered', 'retryable_failed', 'terminal_failed', 'cancelled'
  ) THEN
    RAISE EXCEPTION 'invalid_eve_notification_status' USING ERRCODE = '22023';
  END IF;

  IF p_retry_delay_seconds IS NOT NULL
     AND p_retry_delay_seconds NOT BETWEEN 1 AND 86400 THEN
    RAISE EXCEPTION 'invalid_eve_notification_delay' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_record
    FROM public.eve_notification_records AS r
   WHERE r.id = p_notification_id
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'complete_eve_notification_attempt: notification not found'
      USING ERRCODE = '42501';
  END IF;

  IF v_record.status <> 'sending'
     OR p_lease_token IS NULL
     OR v_record.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'stale_eve_notification_lease' USING ERRCODE = '55000';
  END IF;

  UPDATE public.eve_notification_records AS r
     SET status = p_status,
         attempt_count = r.attempt_count + 1,
         next_attempt_at = CASE
           WHEN p_retry_delay_seconds IS NULL THEN r.next_attempt_at
           ELSE pg_catalog.clock_timestamp()
                + pg_catalog.make_interval(secs => p_retry_delay_seconds)
         END,
         provider_message_id = pg_catalog.left(p_provider_message_id, 300),
         provider_response_class = pg_catalog.left(p_provider_response_class, 100),
         last_error_code = pg_catalog.left(p_error_code, 100),
         lease_token = NULL,
         lease_expires_at = NULL,
         updated_at = pg_catalog.now()
   WHERE r.id = p_notification_id
  RETURNING r.* INTO v_record;

  INSERT INTO public.eve_notification_attempts (
    tenant_id, notification_id, attempt_number, status,
    provider_response_class, error_code
  ) VALUES (
    v_record.tenant_id, v_record.id, v_record.attempt_count, p_status,
    pg_catalog.left(p_provider_response_class, 100),
    pg_catalog.left(p_error_code, 100)
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'notification_id', p_notification_id,
    'status', v_record.status,
    'attempt_number', v_record.attempt_count
  );
END;
$$;

CREATE FUNCTION tenant_guard.defer_eve_notification_attempt(
  p_tenant_id UUID,
  p_notification_id UUID,
  p_lease_token UUID,
  p_delay_seconds INTEGER,
  p_provider_response_class TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_record public.eve_notification_records;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_notification_id IS NULL OR p_lease_token IS NULL
     OR p_delay_seconds IS NULL THEN
    RAISE EXCEPTION 'invalid_eve_notification_deferral' USING ERRCODE = '22023';
  END IF;

  IF p_delay_seconds NOT BETWEEN 1 AND 86400 THEN
    RAISE EXCEPTION 'invalid_eve_notification_delay' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_record
    FROM public.eve_notification_records AS r
   WHERE r.id = p_notification_id
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'defer_eve_notification_attempt: notification not found'
      USING ERRCODE = '42501';
  END IF;

  IF v_record.status <> 'sending'
     OR v_record.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'stale_eve_notification_lease' USING ERRCODE = '55000';
  END IF;

  UPDATE public.eve_notification_records AS r
     SET status = CASE WHEN r.attempt_count = 0 THEN 'pending' ELSE 'retryable_failed' END,
         next_attempt_at = pg_catalog.clock_timestamp()
                           + pg_catalog.make_interval(secs => p_delay_seconds),
         provider_response_class = pg_catalog.left(p_provider_response_class, 100),
         lease_token = NULL,
         lease_expires_at = NULL,
         updated_at = pg_catalog.now()
   WHERE r.id = p_notification_id;

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'notification_id', p_notification_id
  );
END;
$$;

CREATE FUNCTION tenant_guard.expire_eve_notification_record(
  p_tenant_id UUID,
  p_notification_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_record public.eve_notification_records;
  v_lock_timeout TEXT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  -- The transaction mutex a category hold takes (set_eve_retention_hold,
  -- 20260718022535), after enter and before the row lock, so a hold and an
  -- expiry cannot cross. Its wait is bounded at two seconds; a record whose
  -- turn does not come in that time is answered busy.
  v_lock_timeout := pg_catalog.current_setting('lock_timeout');
  PERFORM pg_catalog.set_config('lock_timeout', '2s', TRUE);
  BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('eve_retention:record_hold_expiry', 0)
    );
  EXCEPTION WHEN lock_not_available THEN
    PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, TRUE);
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'notification_id', p_notification_id,
      'expired', FALSE,
      'busy', TRUE
    );
  END;
  PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, TRUE);

  -- No wait on another transaction's row lock: a record of this organization
  -- that another transaction holds is answered busy and listed again by the
  -- next run. A record that is absent or of another organization is refused
  -- as before.
  SELECT r.* INTO v_record
    FROM public.eve_notification_records AS r
   WHERE r.id = p_notification_id
   FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    IF EXISTS (
      SELECT 1
        FROM public.eve_notification_records AS r
       WHERE r.id = p_notification_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'tenant_id', tenant_guard.current_tenant_id(),
        'notification_id', p_notification_id,
        'expired', FALSE,
        'busy', TRUE
      );
    END IF;
    RAISE EXCEPTION 'expire_eve_notification_record: notification not found'
      USING ERRCODE = '42501';
  END IF;

  IF v_record.retention_expires_at > pg_catalog.clock_timestamp()
     OR EXISTS (
       SELECT 1
         FROM public.eve_retention_holds AS h
        WHERE h.tenant_id = v_record.tenant_id
          AND h.status = 'active'
          AND h.scope_type = 'category'
          AND h.target_id = v_record.retention_category
     ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'notification_id', p_notification_id,
      'expired', FALSE
    );
  END IF;

  DELETE FROM public.eve_notification_records AS r
   WHERE r.id = p_notification_id;

  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, action, target_type, target_id, detail
  ) VALUES (
    v_record.tenant_id, 'records.expired', 'notification_record',
    v_record.id::TEXT,
    pg_catalog.jsonb_build_object(
      'retentionCategory', v_record.retention_category,
      'recordCreatedAt', v_record.created_at,
      'retentionExpiresAt', v_record.retention_expires_at
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'notification_id', p_notification_id,
    'expired', TRUE
  );
END;
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.claim_eve_notification_record(UUID, UUID, INTEGER),
  tenant_guard.complete_eve_notification_attempt(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, INTEGER),
  tenant_guard.defer_eve_notification_attempt(UUID, UUID, UUID, INTEGER, TEXT),
  tenant_guard.expire_eve_notification_record(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  tenant_guard.claim_eve_notification_record(UUID, UUID, INTEGER),
  tenant_guard.complete_eve_notification_attempt(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, INTEGER),
  tenant_guard.defer_eve_notification_attempt(UUID, UUID, UUID, INTEGER, TEXT),
  tenant_guard.expire_eve_notification_record(UUID, UUID)
  TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.claim_eve_notification_record(
  p_notification_id UUID,
  p_lease_seconds INTEGER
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
  SELECT r.tenant_id INTO v_tenant FROM public.eve_notification_records AS r WHERE r.id = p_notification_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'notification_id', p_notification_id);
  END IF;

  RETURN tenant_guard.claim_eve_notification_record(v_tenant, p_notification_id, p_lease_seconds);
END;
$$;

CREATE FUNCTION public.complete_eve_notification_attempt(
  p_notification_id UUID,
  p_lease_token UUID,
  p_status TEXT,
  p_provider_message_id TEXT,
  p_provider_response_class TEXT,
  p_error_code TEXT,
  p_retry_delay_seconds INTEGER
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
  SELECT r.tenant_id INTO v_tenant FROM public.eve_notification_records AS r WHERE r.id = p_notification_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'notification_id', p_notification_id);
  END IF;

  RETURN tenant_guard.complete_eve_notification_attempt(
    v_tenant, p_notification_id, p_lease_token, p_status, p_provider_message_id,
    p_provider_response_class, p_error_code, p_retry_delay_seconds
  );
END;
$$;

CREATE FUNCTION public.defer_eve_notification_attempt(
  p_notification_id UUID,
  p_lease_token UUID,
  p_delay_seconds INTEGER,
  p_provider_response_class TEXT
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
  SELECT r.tenant_id INTO v_tenant FROM public.eve_notification_records AS r WHERE r.id = p_notification_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'notification_id', p_notification_id);
  END IF;

  RETURN tenant_guard.defer_eve_notification_attempt(
    v_tenant, p_notification_id, p_lease_token, p_delay_seconds,
    p_provider_response_class
  );
END;
$$;

CREATE FUNCTION public.expire_eve_notification_record(p_notification_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT r.tenant_id INTO v_tenant FROM public.eve_notification_records AS r WHERE r.id = p_notification_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'notification_id', p_notification_id);
  END IF;

  RETURN tenant_guard.expire_eve_notification_record(v_tenant, p_notification_id);
END;
$$;

CREATE FUNCTION public.due_eve_notification_records(p_limit INTEGER)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $fn$
  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('id', d.id, 'tenant_id', d.tenant_id)
             ORDER BY d.turn, d.next_attempt_at, d.created_at, d.id
           ),
           '[]'::JSONB
         )
    FROM (
      SELECT r.id, r.tenant_id, r.next_attempt_at, r.created_at,
             pg_catalog.row_number() OVER (
               PARTITION BY r.tenant_id
               ORDER BY r.next_attempt_at, r.created_at, r.id
             ) AS turn
        FROM public.eve_notification_records AS r
        JOIN public.eve_notification_channel_configs AS c
          ON c.tenant_id = r.tenant_id AND c.channel = r.channel
       WHERE c.enabled
         AND NOT c.paused
         AND r.next_attempt_at <= pg_catalog.clock_timestamp()
         AND r.delivery_expires_at > pg_catalog.clock_timestamp()
         AND (
           r.status IN ('pending', 'retryable_failed')
           OR (r.status = 'sending' AND r.lease_expires_at <= pg_catalog.clock_timestamp())
         )
       ORDER BY turn, r.next_attempt_at, r.created_at, r.id
       LIMIT LEAST(GREATEST(COALESCE(p_limit, 1), 1), 100)
    ) AS d
$fn$;

CREATE FUNCTION public.expired_eve_notification_records(p_limit INTEGER)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $fn$
  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('id', e.id, 'tenant_id', e.tenant_id)
             ORDER BY e.turn, e.retention_expires_at, e.id
           ),
           '[]'::JSONB
         )
    FROM (
      SELECT r.id, r.tenant_id, r.retention_expires_at,
             pg_catalog.row_number() OVER (
               PARTITION BY r.tenant_id
               ORDER BY r.retention_expires_at, r.id
             ) AS turn
        FROM public.eve_notification_records AS r
       WHERE r.retention_expires_at <= pg_catalog.clock_timestamp()
         AND NOT EXISTS (
           SELECT 1
             FROM public.eve_retention_holds AS h
            WHERE h.tenant_id = r.tenant_id
              AND h.status = 'active'
              AND h.scope_type = 'category'
              AND h.target_id = r.retention_category
         )
       ORDER BY turn, r.retention_expires_at, r.id
       LIMIT LEAST(GREATEST(COALESCE(p_limit, 1), 1), 2000)
    ) AS e
$fn$;

REVOKE ALL ON FUNCTION
  public.claim_eve_notification_record(UUID, INTEGER),
  public.complete_eve_notification_attempt(UUID, UUID, TEXT, TEXT, TEXT, TEXT, INTEGER),
  public.defer_eve_notification_attempt(UUID, UUID, INTEGER, TEXT),
  public.expire_eve_notification_record(UUID),
  public.due_eve_notification_records(INTEGER),
  public.expired_eve_notification_records(INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.claim_eve_notification_record(UUID, INTEGER),
  public.complete_eve_notification_attempt(UUID, UUID, TEXT, TEXT, TEXT, TEXT, INTEGER),
  public.defer_eve_notification_attempt(UUID, UUID, INTEGER, TEXT),
  public.expire_eve_notification_record(UUID),
  public.due_eve_notification_records(INTEGER),
  public.expired_eve_notification_records(INTEGER)
  TO service_role;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
