-- AL-2681: three late findings on the operator-notification lane
-- (20261218020150), each verified after that lane's review; a forward file,
-- since that one has merged.
--
-- 1. tenant_guard.claim_eve_notification_record reads its record with
--    SKIP LOCKED. A record of the entered organization that another
--    transaction holds is answered claimed false and busy true, at once and
--    unchanged, so it no longer delays the other records of the same sweep;
--    a later sweep lists and claims it. A record that is absent or of
--    another organization is refused with 42501 as before. Its signature,
--    owner and grants do not change.
-- 2. tenant_guard.expire_eve_notification_record, when its wait for the hold
--    mutex runs out, refuses a record that is absent or of another
--    organization with 42501, as it does when it gets the mutex; only a
--    record of the entered organization is answered busy. Its signature,
--    owner and grants do not change.
-- 3. tenant_guard.complete_eve_notification_attempt always leaves a record
--    reported as retryable_failed due later than the database's clock: the
--    given delay (1 to 86400 seconds) after clock_timestamp(), or 60 seconds
--    after it when the caller sends none. Before, a retry with no delay kept
--    the record's past next attempt and was due again at once. Every other
--    status keeps its next attempt when no delay is sent. Its signature,
--    owner and grants do not change.
--
-- Locks: the replaced functions only (CREATE OR REPLACE takes no table
-- lock). lock_timeout = '5s'.
--
-- Recovery. A run lost between its COMMIT and its ledger row runs again and
-- replaces the same functions with the same bodies; it changes nothing.
--
-- Down, only after the build that relies on these answers is rolled back:
-- re-run, verbatim, the CREATE FUNCTION of
-- tenant_guard.claim_eve_notification_record,
-- tenant_guard.expire_eve_notification_record and
-- tenant_guard.complete_eve_notification_attempt from 20261218020150 as
-- CREATE OR REPLACE FUNCTION, under SET LOCAL ROLE tenant_guard with
-- GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard before it and REVOKE
-- after, in one transaction.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.claim_eve_notification_record(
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
   FOR NO KEY UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    IF EXISTS (
      SELECT 1 FROM public.eve_notification_records AS r WHERE r.id = p_notification_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'tenant_id', tenant_guard.current_tenant_id(),
        'notification_id', p_notification_id,
        'claimed', FALSE,
        'busy', TRUE
      );
    END IF;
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

CREATE OR REPLACE FUNCTION tenant_guard.expire_eve_notification_record(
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
    IF NOT EXISTS (
      SELECT 1 FROM public.eve_notification_records AS r WHERE r.id = p_notification_id
    ) THEN
      RAISE EXCEPTION 'expire_eve_notification_record: notification not found'
        USING ERRCODE = '42501';
    END IF;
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

CREATE OR REPLACE FUNCTION tenant_guard.complete_eve_notification_attempt(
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
           WHEN p_retry_delay_seconds IS NOT NULL
             THEN pg_catalog.clock_timestamp()
                  + pg_catalog.make_interval(secs => p_retry_delay_seconds)
           WHEN p_status = 'retryable_failed'
             THEN pg_catalog.clock_timestamp() + INTERVAL '60 seconds'
           ELSE r.next_attempt_at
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
