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
--
-- Locks: the replaced functions only (CREATE OR REPLACE takes no table
-- lock). lock_timeout = '5s'.
--
-- Recovery. A run lost between its COMMIT and its ledger row runs again and
-- replaces the same functions with the same bodies; it changes nothing.
--
-- Down, only after the build that relies on these answers is rolled back:
-- re-run, verbatim, the CREATE FUNCTION of
-- tenant_guard.claim_eve_notification_record from 20261218020150 as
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
