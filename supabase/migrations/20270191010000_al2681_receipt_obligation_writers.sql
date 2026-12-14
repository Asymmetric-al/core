-- EXPAND-EXCEPTION: The revokes restate existing exclusions. PUBLIC, anon, authenticated, service_role and tenant_guard lack EXECUTE on the three private trigger functions, and PUBLIC, anon, authenticated and tenant_guard lack EXECUTE on public.receipt_file_reissue_pending; the same transaction restates its service_role grant. Signatures, owners and grants stay unchanged for the running release. issue=AL-2681
-- AL-2681 / AL-2671: record the receipt owed by every money fact as a mail-only
-- target in private.receipt_reissues, held from mail.
--
-- Producers (private.queue_financial_receipt_reissue, AFTER INSERT on
-- public.gift_receipt_facts, both triggers sorting after gift_receipt_files_seed):
-- receipt_financial_projection stays as it is for correction, refund and
-- dispute, and the new receipt_obligation_projection runs the same function for
-- initial and void. A second trigger, because the posted-immutability gate
-- refuses any replaced or dropped trigger on a posted table. They read only the new fact, the
-- posted header, prior facts and queue rows; never the stage, the donation,
-- loss_posted or the logs, which still show the state before the change when the
-- trigger runs.
-- - initial, when the posted header is receipt-eligible, an online intake, not
--   recorded outside Asym and not from an import batch: one target, reason first.
-- - refund or dispute with a positive total (a reinstatement included): one
--   target, reason money.
-- - correction: reason money when its total differs from the prior fact,
--   otherwise source_correction.
-- - void: no target; older unsent targets become not_due.
-- - every new target marks older sendable targets superseded; no log is touched.
-- - worker_restricted stays excluded: the label worker owns those facts.
-- Today's label insert for correction, refund and dispute runs byte for byte as
-- before, under the old trigger condition.
--
-- A target is a mail-only row (no predecessor). A label row is never a target
-- here, even after it takes over an owed reason, so a producer never changes a
-- label row and the label mail path stays exactly as it is.
-- Sendable and unsent mean: no linked primary delivery, and a disposition of
-- NULL, held, automatic, uncertain, staff or review (never opened, superseded,
-- not_due, satisfied or ineligible).
--
-- The hold: every inserted row has no predecessor, successor_facts_id = the new
-- fact, completed_at set, an explicit mail_reason and mail_disposition = 'held'.
-- The label mail path serves only rows with a predecessor, and
-- private.register_reissued_receipt_delivery now also refuses a held target, so
-- no mail leaves because of a row written here.
--
-- Nothing a person sees changes: public.receipt_file_reissue_pending and
-- private.check_reissued_receipt_open match a queue row by successor only when it
-- has a predecessor (a label row), which is exactly today's protected set.
--
-- A producer never fails and never waits. The gift advisory lock is already held
-- (private.serialize_receipt_fact_version); older targets are locked only with
-- SKIP LOCKED. A target skipped because another session holds it stays held; the
-- next producer for the same gift closes it, since every newer target supersedes
-- all older sendable targets. The insert names its conflict target
-- (successor_facts_id). No log or Party row is locked.
--
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- -- Restoring the successor match below would show every pending file of a
-- -- gift with a held target as being reissued; the held mail-only rows carry no
-- -- delivery and nothing reads them, so they go with the producers.
-- DELETE FROM private.receipt_reissues WHERE previous_facts_id IS NULL;
-- CREATE OR REPLACE FUNCTION private.queue_financial_receipt_reissue() RETURNS trigger
-- LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
-- BEGIN
--   IF private.receipt_facts_need_reissue(NEW) THEN
--     INSERT INTO private.receipt_reissues(tenant_id,posted_gift_id,previous_facts_id)
--       VALUES(NEW.tenant_id,NEW.posted_gift_id,NEW.id) ON CONFLICT DO NOTHING;
--   END IF;
--   RETURN NEW;
-- END $$;
-- DROP TRIGGER receipt_obligation_projection ON public.gift_receipt_facts;
-- CREATE OR REPLACE FUNCTION private.register_reissued_receipt_delivery() RETURNS trigger
-- LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
-- DECLARE
--   target private.receipt_reissues%ROWTYPE;
-- BEGIN
--   IF NEW.status = 'not_sent' AND NEW.error_code = 'sender_missing' THEN
--     RAISE EXCEPTION 'Sender is not connected for receipt reissue.' USING ERRCODE = '40001';
--   END IF;
--   SELECT q.*
--     INTO target
--     FROM private.receipt_reissues q
--     JOIN public.posted_gifts g ON (g.tenant_id, g.id) = (q.tenant_id, q.posted_gift_id)
--    WHERE q.tenant_id = NEW.tenant_id
--      AND q.successor_facts_id::text = NEW.metadata->>'restriction_reissue'
--      AND g.staged_gift_id = NEW.staged_gift_id
--      FOR UPDATE OF q;
--   IF NOT FOUND
--      OR target.previous_facts_id IS NULL
--      OR NEW.idempotency_key IS DISTINCT FROM 'receipt-reissue/' || target.successor_facts_id::text
--      OR (NEW.status IN ('pending', 'submitting') AND NEW.metadata->>'receipt_facts_id' IS DISTINCT FROM target.successor_facts_id::text)
--      OR authz.receipt_version_obsolete(NEW.tenant_id, NEW.staged_gift_id, target.successor_facts_id::text)
--      OR EXISTS (
--        SELECT 1
--          FROM public.gift_receipt_facts f
--         WHERE (f.tenant_id, f.posted_gift_id) = (target.tenant_id, target.posted_gift_id)
--           AND f.facts_version > (
--             SELECT a.facts_version
--               FROM public.gift_receipt_facts a
--              WHERE a.id = target.successor_facts_id
--           )
--      )
--      OR private.reissue_delivery_disposition(NEW.tenant_id, NEW.staged_gift_id, NEW.recipient_id) IS DISTINCT FROM 'automatic' THEN
--     RAISE EXCEPTION 'Receipt reissue is no longer due.' USING ERRCODE = '40001';
--   END IF;
--   UPDATE private.receipt_reissues
--      SET mail_disposition = 'opened'
--    WHERE id = target.id;
--   RETURN NEW;
-- END $$;
-- CREATE OR REPLACE FUNCTION public.receipt_file_reissue_pending(file public.gift_receipt_files)
-- RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
--  SELECT EXISTS (SELECT 1 FROM public.gift_receipt_files r JOIN private.receipt_reissues q ON q.tenant_id=r.tenant_id
--     AND (q.previous_facts_id=r.facts_id OR (q.successor_facts_id=r.facts_id AND r.status<>'ready'))
--    WHERE (r.tenant_id,r.id,r.facts_id)=(file.tenant_id,file.id,file.facts_id))
-- $$;
-- CREATE OR REPLACE FUNCTION private.check_reissued_receipt_open() RETURNS trigger
-- LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
-- BEGIN
--   IF NEW.status='pending' AND NEW.metadata ? 'restriction_reissue'
--      AND NEW.metadata->>'receipt_file_refusal'='corrected_receipt_file_unavailable' THEN
--     NEW.status:='not_sent';
--     NEW.error_code:='corrected_receipt_file_unavailable';
--     NEW.error_message:='The corrected receipt has no verified PDF for this adjustment. No email was sent.';
--   ELSIF NEW.status='pending' AND NEW.metadata ? 'restriction_reissue'
--      AND NEW.metadata->>'receipt_file_refusal'='receipt_file_not_ready' THEN
--     NEW.status:='not_sent';
--     NEW.error_code:='receipt_file_not_ready';
--     NEW.error_message:='The reissued receipt PDF could not be verified. No email was sent.';
--   ELSIF NEW.status='pending' AND NOT (NEW.metadata ? 'restriction_reissue') AND
--      NOT (NEW.resend_of IS NOT NULL AND (NEW.metadata->>'reviewed_receipt') IS NOT DISTINCT FROM 'true') AND EXISTS (
--       SELECT 1 FROM private.receipt_reissues q JOIN public.posted_gifts g ON (g.tenant_id,g.id)=(q.tenant_id,q.posted_gift_id)
--         WHERE g.tenant_id=NEW.tenant_id AND g.staged_gift_id=NEW.staged_gift_id
--           AND q.successor_facts_id::text=NEW.metadata->>'receipt_facts_id') THEN
--     NEW.status:='not_sent'; NEW.error_code:='receipt_delivery_requires_review';
--   END IF;
--   RETURN NEW;
-- END $$;
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.queue_financial_receipt_reissue() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  gift public.posted_gifts%ROWTYPE;
  prior_total bigint;
  reason text;
BEGIN
  IF NEW.fact_reason IN ('correction', 'refund', 'dispute') THEN
  IF private.receipt_facts_need_reissue(NEW) THEN
    INSERT INTO private.receipt_reissues(tenant_id,posted_gift_id,previous_facts_id)
      VALUES(NEW.tenant_id,NEW.posted_gift_id,NEW.id) ON CONFLICT DO NOTHING;
  END IF;
  END IF;

  IF NEW.fact_reason = 'initial' THEN
    SELECT g.*
      INTO gift
      FROM public.posted_gifts g
     WHERE (g.tenant_id, g.id) = (NEW.tenant_id, NEW.posted_gift_id);
    IF FOUND
       AND gift.receipt_eligibility = 'eligible'
       AND gift.posting_kind = 'online_intake'
       AND gift.recorded_outside_asym IS FALSE
       AND gift.import_batch_id IS NULL
       AND NEW.total_amount_cents > 0 THEN
      reason := 'first';
    END IF;
  ELSIF NEW.fact_reason IN ('refund', 'dispute') THEN
    IF NEW.total_amount_cents > 0 THEN
      reason := 'money';
    END IF;
  ELSIF NEW.fact_reason = 'correction' THEN
    SELECT f.total_amount_cents
      INTO prior_total
      FROM public.gift_receipt_facts f
     WHERE (f.tenant_id, f.posted_gift_id) = (NEW.tenant_id, NEW.posted_gift_id)
       AND f.facts_version < NEW.facts_version
     ORDER BY f.facts_version DESC
     LIMIT 1;
    reason := CASE
      WHEN prior_total IS DISTINCT FROM NEW.total_amount_cents THEN 'money'
      ELSE 'source_correction'
    END;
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
      pg_catalog.clock_timestamp(), reason, 'held'
    )
    ON CONFLICT (successor_facts_id) DO NOTHING;
  END IF;

  RETURN NEW;
END $$;

ALTER FUNCTION private.queue_financial_receipt_reissue() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.queue_financial_receipt_reissue() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER receipt_obligation_projection
  AFTER INSERT ON public.gift_receipt_facts
  FOR EACH ROW
  WHEN (NEW.fact_reason IN ('initial', 'void'))
  EXECUTE FUNCTION private.queue_financial_receipt_reissue();

CREATE OR REPLACE FUNCTION private.register_reissued_receipt_delivery() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  target private.receipt_reissues%ROWTYPE;
BEGIN
  IF NEW.status = 'not_sent' AND NEW.error_code = 'sender_missing' THEN
    RAISE EXCEPTION 'Sender is not connected for receipt reissue.' USING ERRCODE = '40001';
  END IF;
  SELECT q.*
    INTO target
    FROM private.receipt_reissues q
    JOIN public.posted_gifts g ON (g.tenant_id, g.id) = (q.tenant_id, q.posted_gift_id)
   WHERE q.tenant_id = NEW.tenant_id
     AND q.successor_facts_id::text = NEW.metadata->>'restriction_reissue'
     AND g.staged_gift_id = NEW.staged_gift_id
     FOR UPDATE OF q;
  IF NOT FOUND
     OR target.previous_facts_id IS NULL
     OR target.mail_disposition IS NOT DISTINCT FROM 'held'
     OR NEW.idempotency_key IS DISTINCT FROM 'receipt-reissue/' || target.successor_facts_id::text
     OR (NEW.status IN ('pending', 'submitting') AND NEW.metadata->>'receipt_facts_id' IS DISTINCT FROM target.successor_facts_id::text)
     OR authz.receipt_version_obsolete(NEW.tenant_id, NEW.staged_gift_id, target.successor_facts_id::text)
     OR EXISTS (
       SELECT 1
         FROM public.gift_receipt_facts f
        WHERE (f.tenant_id, f.posted_gift_id) = (target.tenant_id, target.posted_gift_id)
          AND f.facts_version > (
            SELECT a.facts_version
              FROM public.gift_receipt_facts a
             WHERE a.id = target.successor_facts_id
          )
     )
     OR private.reissue_delivery_disposition(NEW.tenant_id, NEW.staged_gift_id, NEW.recipient_id) IS DISTINCT FROM 'automatic' THEN
    RAISE EXCEPTION 'Receipt reissue is no longer due.' USING ERRCODE = '40001';
  END IF;
  UPDATE private.receipt_reissues
     SET mail_disposition = 'opened'
   WHERE id = target.id;
  RETURN NEW;
END $$;

ALTER FUNCTION private.register_reissued_receipt_delivery() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.register_reissued_receipt_delivery() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION public.receipt_file_reissue_pending(file public.gift_receipt_files)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
 SELECT EXISTS (SELECT 1 FROM public.gift_receipt_files r JOIN private.receipt_reissues q ON q.tenant_id=r.tenant_id
    AND (q.previous_facts_id=r.facts_id
         OR (q.previous_facts_id IS NOT NULL AND q.successor_facts_id=r.facts_id AND r.status<>'ready'))
   WHERE (r.tenant_id,r.id,r.facts_id)=(file.tenant_id,file.id,file.facts_id))
$$;

ALTER FUNCTION public.receipt_file_reissue_pending(public.gift_receipt_files) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.receipt_file_reissue_pending(public.gift_receipt_files) FROM PUBLIC, anon, authenticated, tenant_guard;
GRANT EXECUTE ON FUNCTION public.receipt_file_reissue_pending(public.gift_receipt_files) TO service_role;

CREATE OR REPLACE FUNCTION private.check_reissued_receipt_open() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.status='pending' AND NEW.metadata ? 'restriction_reissue'
     AND NEW.metadata->>'receipt_file_refusal'='corrected_receipt_file_unavailable' THEN
    NEW.status:='not_sent';
    NEW.error_code:='corrected_receipt_file_unavailable';
    NEW.error_message:='The corrected receipt has no verified PDF for this adjustment. No email was sent.';
  ELSIF NEW.status='pending' AND NEW.metadata ? 'restriction_reissue'
     AND NEW.metadata->>'receipt_file_refusal'='receipt_file_not_ready' THEN
    NEW.status:='not_sent';
    NEW.error_code:='receipt_file_not_ready';
    NEW.error_message:='The reissued receipt PDF could not be verified. No email was sent.';
  ELSIF NEW.status='pending' AND NOT (NEW.metadata ? 'restriction_reissue') AND
     NOT (NEW.resend_of IS NOT NULL AND (NEW.metadata->>'reviewed_receipt') IS NOT DISTINCT FROM 'true') AND EXISTS (
      SELECT 1 FROM private.receipt_reissues q JOIN public.posted_gifts g ON (g.tenant_id,g.id)=(q.tenant_id,q.posted_gift_id)
        WHERE g.tenant_id=NEW.tenant_id AND g.staged_gift_id=NEW.staged_gift_id
          AND q.previous_facts_id IS NOT NULL
          AND q.successor_facts_id::text=NEW.metadata->>'receipt_facts_id') THEN
    NEW.status:='not_sent'; NEW.error_code:='receipt_delivery_requires_review';
  END IF;
  RETURN NEW;
END $$;

ALTER FUNCTION private.check_reissued_receipt_open() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_reissued_receipt_open() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMIT;
