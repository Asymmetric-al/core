-- AL-2671 FR-219. Giving refuses a refund or dispute message when the gift has
-- too little money left that nothing else holds. When a dispute, a refund, a staff
-- request or a correction gives money back, the refused messages of that gift
-- return to the ordinary worker in the same transaction. The worker decides again: a
-- message that still does not fit stops again and waits for the next release.
--
-- Locks. A release holds the gift and then takes the refused messages. A person
-- who decides on such a message holds the message and then waits for the gift.
-- private.return_refused_messages therefore never waits in a lock queue: it asks
-- again for half a second and then fails with 55P03. The person's decision
-- stands, and the job that released the money repeats its own work. A wait would
-- not do, even a short one: the person began to wait earlier, so PostgreSQL could
-- end the person's command as the deadlock.
--
-- Recovery. This transaction creates one function and seven triggers. A second
-- run has the same effect. This read-only check returns true after commit:
-- Check begins
-- SELECT count(*) = 7 AS committed FROM pg_catalog.pg_trigger
--  WHERE tgfoid = pg_catalog.to_regprocedure('private.return_refused_messages()');
-- Check ends
--
-- Down: the matching rollback_ file drops the triggers and the function.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.return_refused_messages() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  payment record;
  gift record;
  give_up timestamptz := pg_catalog.clock_timestamp() + interval '500 milliseconds';
BEGIN
  IF TG_TABLE_NAME = 'stripe_connect_events' THEN
    SELECT d.id, d.tenant_id INTO payment
      FROM public.donations AS d
     WHERE d.tenant_id = NEW.tenant_id
       AND d.provider_account_ref = NEW.provider_account_id
       AND d.livemode = NEW.livemode
       AND d.stripe_payment_intent_id = NEW.raw_payload -> 'data' -> 'object' ->> 'payment_intent'
       AND d.intake_format = 'line_based';
  ELSIF TG_TABLE_NAME = 'posted_gift_entries' THEN
    SELECT p.donation_id AS id, p.tenant_id INTO payment
      FROM public.posted_gifts AS p
     WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.posted_gift_id;
  ELSE
    SELECT d.id, d.tenant_id INTO payment
      FROM public.donations AS d
     WHERE d.tenant_id = coalesce(NEW.tenant_id, OLD.tenant_id)
       AND d.id = coalesce(NEW.donation_id, OLD.donation_id);
  END IF;

  IF payment.id IS NULL THEN
    RETURN NULL;
  END IF;

  -- A worker refuses a message while it holds the gift. With the gift held here,
  -- no refusal can miss this release.
  LOOP
    BEGIN
      SELECT d.tenant_id, d.provider_account_ref, d.livemode, d.stripe_payment_intent_id, d.stripe_refund_ids, d.currency, d.amount, d.id
        INTO gift
        FROM public.donations AS d
       WHERE d.tenant_id = payment.tenant_id AND d.id = payment.id
         FOR NO KEY UPDATE NOWAIT;

      IF gift.stripe_payment_intent_id IS NULL THEN
        RETURN NULL;
      END IF;

      PERFORM e.id
         FROM public.stripe_connect_events AS e
        WHERE e.tenant_id = gift.tenant_id
          AND e.provider_account_id = gift.provider_account_ref
          AND e.livemode = gift.livemode
          AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = gift.stripe_payment_intent_id
          AND e.processing_status = 'deferred'
          AND (e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.dispute.%')
          AND e.processing_outcome ->> 'outcome' = 'needs_review'
        ORDER BY e.id
          FOR NO KEY UPDATE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF pg_catalog.clock_timestamp() >= give_up THEN
        RAISE;
      END IF;

      PERFORM pg_catalog.pg_sleep(0.02);
    END;
  END LOOP;

  -- A message that waits for its payment, has another currency, asks for more than
  -- was paid, or tells a total without its refunds was not refused for want of money. Nor was one that names
  -- an unknown refund while the gift still shows a refund that nobody has named.
  -- review_retry keeps the amount of the message held until the worker has
  -- looked at it again.
  UPDATE public.stripe_connect_events AS e
     SET processing_outcome = (e.processing_outcome - ARRAY['refund_attempt', 'dispute_attempt', 'stage_missing_at_claim'])
           || '{"outcome": "deferred_to_wp8c", "review_retry": true}'::jsonb,
         max_attempts = greatest(e.max_attempts, e.process_attempts + 1),
         next_attempt_at = pg_catalog.clock_timestamp(),
         updated_at = pg_catalog.clock_timestamp()
   WHERE e.tenant_id = gift.tenant_id
     AND e.provider_account_id = gift.provider_account_ref
     AND e.livemode = gift.livemode
     AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = gift.stripe_payment_intent_id
     AND e.processing_status = 'deferred'
     AND (e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.dispute.%')
     AND e.processing_outcome ->> 'outcome' = 'needs_review'
     AND e.processing_outcome ->> 'awaiting_stage' IS DISTINCT FROM 'true'
     AND coalesce(e.raw_payload -> 'data' -> 'object' ->> 'currency', gift.currency) = gift.currency
     AND CASE WHEN e.event_type = 'charge.refunded'
           THEN pg_catalog.jsonb_typeof(e.raw_payload -> 'data' -> 'object' -> 'refunds' -> 'data') = 'array'
           ELSE coalesce(e.raw_payload -> 'data' -> 'object' -> 'amount' <= pg_catalog.to_jsonb(gift.amount), true) END
     AND (e.processing_outcome ->> 'unidentified_refund' IS NULL
       OR e.processing_outcome ->> 'unidentified_refund' = ANY (gift.stripe_refund_ids)
       OR (SELECT cash.unidentified = 0 FROM private.unposted_refund_cash(gift.tenant_id, gift.id, NULL, NULL) AS cash));

  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION private.return_refused_messages() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- A refused message holds its own amount. Its end can make room for another.
-- This trigger comes first because Giving's jobs also lock this table first.
CREATE OR REPLACE TRIGGER return_refused_messages_message
  AFTER UPDATE OF processing_status ON public.stripe_connect_events
  FOR EACH ROW WHEN (
    OLD.processing_status = 'deferred' AND NEW.processing_status IN ('processed', 'ignored')
    AND (OLD.processing_outcome ->> 'outcome' = 'needs_review' OR OLD.processing_outcome ?| ARRAY['review_retry', 'unidentified_refund'])
    AND (NEW.event_type LIKE 'charge.refund%' OR NEW.event_type LIKE 'refund.%' OR NEW.event_type LIKE 'charge.dispute.%'))
  EXECUTE FUNCTION private.return_refused_messages();

CREATE OR REPLACE TRIGGER return_refused_messages_dispute
  AFTER INSERT OR UPDATE OF status ON public.gift_disputes
  FOR EACH ROW WHEN (NEW.status IN ('won', 'closed'))
  EXECUTE FUNCTION private.return_refused_messages();

CREATE OR REPLACE TRIGGER return_refused_messages_refund
  AFTER UPDATE OF state ON private.gift_refunds
  FOR EACH ROW WHEN (NEW.state = 'failed' AND OLD.state <> 'failed')
  EXECUTE FUNCTION private.return_refused_messages();

CREATE OR REPLACE TRIGGER return_refused_messages_request
  AFTER UPDATE OF state ON private.posted_refund_reservations
  FOR EACH ROW WHEN (NEW.state = 'released' AND OLD.state <> 'released')
  EXECUTE FUNCTION private.return_refused_messages();

CREATE OR REPLACE TRIGGER return_refused_messages_attempt
  AFTER UPDATE OF state, provider_outcome ON public.contribution_refund_attempts
  FOR EACH ROW WHEN (
    (OLD.state = 'claimed' OR coalesce(OLD.provider_outcome ->> 'status' IN ('pending', 'requires_action', 'local_update_failed'), false))
    AND NEW.state <> 'claimed'
    AND NOT coalesce(NEW.provider_outcome ->> 'status' IN ('pending', 'requires_action', 'local_update_failed'), false))
  EXECUTE FUNCTION private.return_refused_messages();

CREATE OR REPLACE TRIGGER return_refused_messages_claim
  AFTER DELETE ON public.contribution_refund_attempts
  FOR EACH ROW WHEN (
    OLD.state = 'claimed' OR coalesce(OLD.provider_outcome ->> 'status' IN ('pending', 'requires_action', 'local_update_failed'), false))
  EXECUTE FUNCTION private.return_refused_messages();

-- A correction that raises the gift. A move to another fund writes two entries on
-- one line and leaves the total alone; its positive entry ends in ':to'.
CREATE OR REPLACE TRIGGER return_refused_messages_correction
  AFTER INSERT ON public.posted_gift_entries
  FOR EACH ROW WHEN (
    NEW.entry_kind = 'correction_delta' AND NEW.amount_delta_cents > 0 AND NEW.source_key NOT LIKE '%:to')
  EXECUTE FUNCTION private.return_refused_messages();

COMMIT;
