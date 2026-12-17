-- EXPAND-EXCEPTION: The revokes restate default exclusions on three functions this file creates: PUBLIC, anon, authenticated and service_role lack EXECUTE on the private helper, which only tenant_guard may run, and on the tenant_guard entry, which only service_role may run; the public entry is granted to service_role in the same transaction. The one replaced trigger function keeps its signature, owner and grants, so the running release keeps working. issue=AL-2681
-- AL-2681 / AL-2671: mail a receipt owed after money goes back, and record a
-- failure before any delivery opens.
--
-- private.queue_financial_receipt_reissue (replaced whole): a new first,
-- money or source-correction target is written released (mail_disposition
-- NULL) instead of held. The overtaken-label close of 20270217010000 is
-- already in effect, so a released target is listed only while its version is
-- the current head with an admitted ready file. Rows already held stay held:
-- nothing here changes an existing held row, and nothing historical is listed
-- or sent.
--
-- A correction that leaves the total carries an unsent first or money reason.
-- It also carries the reason of the immediate predecessor's opened row whose
-- receipt-reissue/<facts> log was never claimed (pending, or not_sent before
-- any claim), after locking that log FOR NO KEY UPDATE NOWAIT, so a claim in
-- progress makes the correction fail with 55P03 instead of mailing twice; the
-- new version supersedes that log. It never carries the reason of a row whose
-- exact version was already delivered to the gift's donor, so an ordinary
-- receipt of a held amount correction counts as sent. An earlier version's
-- delivery does not count: a later refund or dispute still owes a receipt.
--
-- public.mail_delivery_defer_target_anchored(expected tenant, staged gift,
-- facts, reason) -> tenant_guard.mail_delivery_defer_target_anchored ->
-- private.defer_receipt_target: the mail schedule's result operation for a
-- released target that failed before a delivery opened (no sender, no usable
-- address, the donor changed, the file is not ready, or the preparation
-- failed). Under the gift lock it counts the failure, keeps the reason and
-- sets the next attempt 30, 60 and then 120 minutes later; the fourth failure
-- parks the target as review with no next attempt. It changes only a released
-- target with no delivery that is due now, so a repeat before the next attempt
-- changes nothing and answers deferred false. Another organization's call is
-- refused as mail_anchor_not_found.
--
-- Locks: CREATE OR REPLACE FUNCTION and CREATE FUNCTION lock only the
-- functions they create or replace; no table is read or written by this file.
--
-- Down: run as the migrating postgres role after the application has stopped
-- calling public.mail_delivery_defer_target_anchored. It holds again every
-- mail-only target still released with no delivery, so the earlier release
-- neither lists it nor refuses a staff send for it; failure counts and reasons
-- stay, which the earlier definitions accept. Opened and closed rows keep
-- their disposition.
-- Down begins
-- BEGIN;
-- DROP FUNCTION public.mail_delivery_defer_target_anchored(uuid, uuid, uuid, text);
-- SET LOCAL ROLE tenant_guard;
-- DROP FUNCTION tenant_guard.mail_delivery_defer_target_anchored(uuid, uuid, uuid, text);
-- RESET ROLE;
-- DROP FUNCTION private.defer_receipt_target(uuid, uuid, uuid, text);
-- CREATE OR REPLACE FUNCTION private.queue_financial_receipt_reissue() RETURNS trigger
-- LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
-- DECLARE
--   gift public.posted_gifts%ROWTYPE;
--   in_scope boolean;
--   prior_total bigint;
--   carried text;
--   reason text;
-- BEGIN
--   IF NEW.fact_reason IN ('correction', 'refund', 'dispute') THEN
--   IF private.receipt_facts_need_reissue(NEW) THEN
--     INSERT INTO private.receipt_reissues(tenant_id,posted_gift_id,previous_facts_id)
--       VALUES(NEW.tenant_id,NEW.posted_gift_id,NEW.id) ON CONFLICT DO NOTHING;
--   END IF;
--   END IF;
--
--   SELECT g.*
--     INTO gift
--     FROM public.posted_gifts g
--    WHERE (g.tenant_id, g.id) = (NEW.tenant_id, NEW.posted_gift_id);
--   in_scope := FOUND
--     AND gift.receipt_eligibility = 'eligible'
--     AND gift.posting_kind = 'online_intake'
--     AND gift.recorded_outside_asym IS FALSE
--     AND gift.import_batch_id IS NULL;
--
--   IF NEW.fact_reason = 'initial' THEN
--     IF in_scope AND NEW.total_amount_cents > 0 THEN
--       reason := 'first';
--     END IF;
--   ELSIF NEW.fact_reason IN ('refund', 'dispute') THEN
--     IF in_scope AND NEW.total_amount_cents > 0 THEN
--       reason := 'money';
--     END IF;
--   ELSIF NEW.fact_reason = 'correction' AND in_scope THEN
--     SELECT f.total_amount_cents
--       INTO prior_total
--       FROM public.gift_receipt_facts f
--      WHERE (f.tenant_id, f.posted_gift_id) = (NEW.tenant_id, NEW.posted_gift_id)
--        AND f.facts_version < NEW.facts_version
--      ORDER BY f.facts_version DESC
--      LIMIT 1;
--     IF prior_total IS DISTINCT FROM NEW.total_amount_cents THEN
--       reason := 'money';
--     ELSE
--       SELECT o.mail_reason
--         INTO carried
--         FROM private.receipt_reissues o
--        WHERE (o.tenant_id, o.posted_gift_id) = (NEW.tenant_id, NEW.posted_gift_id)
--          AND o.successor_facts_id IS DISTINCT FROM NEW.id
--          AND o.mail_reason IN ('first', 'money')
--          AND o.primary_delivery_id IS NULL
--          AND (o.mail_disposition IS NULL
--               OR o.mail_disposition IN ('held', 'automatic', 'uncertain', 'staff', 'review'))
--        ORDER BY o.mail_reason = 'money' DESC, o.id
--        LIMIT 1;
--       reason := COALESCE(carried, 'source_correction');
--     END IF;
--   END IF;
--
--   IF NEW.fact_reason = 'void' OR (reason IS NOT NULL AND NEW.fact_reason <> 'initial') THEN
--     UPDATE private.receipt_reissues q
--        SET mail_disposition = CASE WHEN NEW.fact_reason = 'void' THEN 'not_due' ELSE 'superseded' END
--      WHERE q.id IN (
--        SELECT o.id
--          FROM private.receipt_reissues o
--         WHERE (o.tenant_id, o.posted_gift_id) = (NEW.tenant_id, NEW.posted_gift_id)
--           AND o.previous_facts_id IS NULL
--           AND o.successor_facts_id IS DISTINCT FROM NEW.id
--           AND o.primary_delivery_id IS NULL
--           AND (o.mail_disposition IS NULL
--                OR o.mail_disposition IN ('held', 'automatic', 'uncertain', 'staff', 'review'))
--         ORDER BY o.id
--           FOR UPDATE SKIP LOCKED
--      );
--   END IF;
--
--   IF reason IS NOT NULL THEN
--     INSERT INTO private.receipt_reissues(
--       tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
--       completed_at, mail_reason, mail_disposition
--     )
--     VALUES (
--       NEW.tenant_id, NEW.posted_gift_id, NULL, NEW.id,
--       pg_catalog.clock_timestamp(), reason, 'held'
--     )
--     ON CONFLICT (successor_facts_id) DO NOTHING;
--   END IF;
--
--   RETURN NEW;
-- END $$;
-- UPDATE private.receipt_reissues
--    SET mail_disposition = 'held', next_attempt_at = NULL
--  WHERE previous_facts_id IS NULL AND mail_disposition IS NULL;
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.queue_financial_receipt_reissue() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  gift public.posted_gifts%ROWTYPE;
  in_scope boolean;
  prior_id uuid;
  prior_total bigint;
  carried text;
  reason text;
BEGIN
  IF NEW.fact_reason IN ('correction', 'refund', 'dispute') THEN
  IF private.receipt_facts_need_reissue(NEW) THEN
    INSERT INTO private.receipt_reissues(tenant_id,posted_gift_id,previous_facts_id)
      VALUES(NEW.tenant_id,NEW.posted_gift_id,NEW.id) ON CONFLICT DO NOTHING;
  END IF;
  END IF;

  SELECT g.*
    INTO gift
    FROM public.posted_gifts g
   WHERE (g.tenant_id, g.id) = (NEW.tenant_id, NEW.posted_gift_id);
  in_scope := FOUND
    AND gift.receipt_eligibility = 'eligible'
    AND gift.posting_kind = 'online_intake'
    AND gift.recorded_outside_asym IS FALSE
    AND gift.import_batch_id IS NULL;

  IF NEW.fact_reason = 'initial' THEN
    IF in_scope AND NEW.total_amount_cents > 0 THEN
      reason := 'first';
    END IF;
  ELSIF NEW.fact_reason IN ('refund', 'dispute') THEN
    IF in_scope AND NEW.total_amount_cents > 0 THEN
      reason := 'money';
    END IF;
  ELSIF NEW.fact_reason = 'correction' AND in_scope THEN
    SELECT f.id, f.total_amount_cents
      INTO prior_id, prior_total
      FROM public.gift_receipt_facts f
     WHERE (f.tenant_id, f.posted_gift_id) = (NEW.tenant_id, NEW.posted_gift_id)
       AND f.facts_version < NEW.facts_version
     ORDER BY f.facts_version DESC
     LIMIT 1;
    IF prior_total IS DISTINCT FROM NEW.total_amount_cents THEN
      reason := 'money';
    ELSE
      PERFORM 1
         FROM public.email_send_logs l
        WHERE l.tenant_id = NEW.tenant_id
          AND l.idempotency_key = 'receipt-reissue/' || prior_id::text
        ORDER BY l.id
          FOR NO KEY UPDATE OF l NOWAIT;
      SELECT o.mail_reason
        INTO carried
        FROM private.receipt_reissues o
       WHERE (o.tenant_id, o.posted_gift_id) = (NEW.tenant_id, NEW.posted_gift_id)
         AND o.successor_facts_id IS DISTINCT FROM NEW.id
         AND o.mail_reason IN ('first', 'money')
         AND ((o.primary_delivery_id IS NULL
               AND (o.mail_disposition IS NULL
                    OR o.mail_disposition IN ('held', 'automatic', 'uncertain', 'staff', 'review')))
              OR (o.successor_facts_id = prior_id
                  AND o.mail_disposition = 'opened'
                  AND NOT EXISTS (
                    SELECT 1
                      FROM public.email_send_logs l
                     WHERE l.tenant_id = o.tenant_id
                       AND l.idempotency_key = 'receipt-reissue/' || o.successor_facts_id::text
                       AND (l.status NOT IN ('pending', 'not_sent')
                            OR l.claimed_at IS NOT NULL
                            OR l.sent_at IS NOT NULL)
                  )))
         AND NOT EXISTS (
           SELECT 1
             FROM public.email_send_logs l
             JOIN public.staged_gifts sg
               ON (sg.tenant_id, sg.id) = (l.tenant_id, l.staged_gift_id)
            WHERE l.tenant_id = o.tenant_id
              AND l.staged_gift_id = gift.staged_gift_id
              AND l.purpose IN ('receipt', 'updated_receipt')
              AND l.recipient_kind = 'donor'
              AND l.recipient_id = sg.donor_id
              AND l.metadata->>'receipt_facts_id' = o.successor_facts_id::text
              AND (l.status IN ('sent', 'bounced', 'complained') OR l.sent_at IS NOT NULL)
         )
       ORDER BY o.mail_reason = 'money' DESC, o.id
       LIMIT 1;
      reason := COALESCE(carried, 'source_correction');
    END IF;
  END IF;

  IF NEW.fact_reason = 'void' OR (reason IS NOT NULL AND NEW.fact_reason <> 'initial') THEN
    UPDATE private.receipt_reissues q
       SET mail_disposition = CASE WHEN NEW.fact_reason = 'void' THEN 'not_due' ELSE 'superseded' END
     WHERE q.id IN (
       SELECT o.id
         FROM private.receipt_reissues o
        WHERE (o.tenant_id, o.posted_gift_id) = (NEW.tenant_id, NEW.posted_gift_id)
          AND o.previous_facts_id IS NULL
          AND o.successor_facts_id IS DISTINCT FROM NEW.id
          AND o.primary_delivery_id IS NULL
          AND (o.mail_disposition IS NULL
               OR o.mail_disposition IN ('held', 'automatic', 'uncertain', 'staff', 'review'))
        ORDER BY o.id
          FOR UPDATE SKIP LOCKED
     );
  END IF;

  IF reason IS NOT NULL THEN
    INSERT INTO private.receipt_reissues(
      tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
      completed_at, mail_reason, mail_disposition
    )
    VALUES (
      NEW.tenant_id, NEW.posted_gift_id, NULL, NEW.id,
      pg_catalog.clock_timestamp(), reason, NULL
    )
    ON CONFLICT (successor_facts_id) DO NOTHING;
  END IF;

  RETURN NEW;
END $$;

CREATE FUNCTION private.defer_receipt_target(p_tenant uuid, p_staged_gift uuid, p_facts uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  target private.receipt_reissues%ROWTYPE;
  v_now timestamptz;
  v_count integer;
  v_next timestamptz;
  v_disposition text;
BEGIN
  IF p_tenant IS NULL
     OR pg_catalog.current_setting('app.current_tenant_id', true) IS DISTINCT FROM p_tenant::text THEN
    RAISE EXCEPTION 'Receipt mail context changed.' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR p_reason NOT IN (
    'sender_missing', 'recipient_invalid', 'recipient_changed',
    'receipt_file_not_ready', 'receipt_preparation_failed'
  ) THEN
    RAISE EXCEPTION 'Unknown receipt mail failure.' USING ERRCODE = '22023';
  END IF;
  SELECT q.*
    INTO target
    FROM private.receipt_reissues q
    JOIN public.posted_gifts g ON (g.tenant_id, g.id) = (q.tenant_id, q.posted_gift_id)
   WHERE q.tenant_id = p_tenant
     AND q.previous_facts_id IS NULL
     AND q.successor_facts_id = p_facts
     AND g.staged_gift_id = p_staged_gift;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('deferred', false);
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(target.posted_gift_id::text, 2681)
  );
  SELECT q.*
    INTO target
    FROM private.receipt_reissues q
   WHERE q.id = target.id
     FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF target.mail_disposition IS NOT NULL
     OR target.primary_delivery_id IS NOT NULL
     OR target.next_attempt_at > v_now THEN
    RETURN pg_catalog.jsonb_build_object(
      'deferred', false,
      'disposition', target.mail_disposition,
      'failure_count', target.failure_count,
      'next_attempt_at', target.next_attempt_at
    );
  END IF;
  v_count := LEAST(target.failure_count + 1, 4);
  IF v_count > 3 THEN
    v_disposition := 'review';
  ELSE
    v_next := v_now + pg_catalog.make_interval(mins => 30 * (1 << (v_count - 1)));
  END IF;
  UPDATE private.receipt_reissues q
     SET failure_count = v_count,
         reason_code = p_reason,
         next_attempt_at = v_next,
         mail_disposition = v_disposition
   WHERE q.id = target.id;
  RETURN pg_catalog.jsonb_build_object(
    'deferred', true,
    'disposition', v_disposition,
    'failure_count', v_count,
    'next_attempt_at', v_next
  );
END $$;
ALTER FUNCTION private.defer_receipt_target(uuid, uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.defer_receipt_target(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.defer_receipt_target(uuid, uuid, uuid, text) TO tenant_guard;

CREATE FUNCTION tenant_guard.mail_delivery_defer_target_anchored(p_tenant_id uuid, p_source_id uuid, p_facts_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  RETURN private.defer_receipt_target(p_tenant_id, p_source_id, p_facts_id, p_reason);
END;
$$;

CREATE FUNCTION public.mail_delivery_defer_target_anchored(p_expected_tenant_id uuid, p_source_id uuid, p_facts_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT s.tenant_id INTO v_tenant
    FROM tenant_guard.mail_gateway_anchors AS s
   WHERE s.tenant_id = p_expected_tenant_id
     AND s.id = p_source_id
     AND s.kind = 'staged_gift'
     AND s.purpose = 'receipt';
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE = '42501'; END IF;
  RETURN tenant_guard.mail_delivery_defer_target_anchored(v_tenant, p_source_id, p_facts_id, p_reason);
EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM = 'tenant_guard: another tenant is already set in this transaction' THEN
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RAISE;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.mail_delivery_defer_target_anchored(uuid, uuid, uuid, text), public.mail_delivery_defer_target_anchored(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.mail_delivery_defer_target_anchored(uuid, uuid, uuid, text), public.mail_delivery_defer_target_anchored(uuid, uuid, uuid, text) TO service_role;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.mail_delivery_defer_target_anchored(uuid, uuid, uuid, text) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
NOTIFY pgrst, 'reload schema';
COMMIT;
