-- AL-3339, ISM-27. A successful dispatch confirms handoff only. Project
-- the outcome for that request without exposing recipient or provider data.
-- Down: restore admin_workflow_run_summaries from 20270144010000 and
-- receipt_request_work from 20270223010000, then remove both new triggers
-- and their functions. Retain the private evidence with its dispatches.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- A receipt can finish without a delivery log, and attachment retries reuse
-- one inbound row. Keep only facts that would otherwise be lost. No caller
-- can read or set these outcomes, and removing a dispatch removes its fact.
CREATE TABLE private.workflow_mail_outcomes (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  dispatch_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN (
    'already_sent', 'superseded', 'not_due', 'receipt_failed',
    'attachments_failed', 'attachments_retrieved'
  )),
  PRIMARY KEY (tenant_id, dispatch_id),
  FOREIGN KEY (tenant_id, dispatch_id)
    REFERENCES public.workflow_dispatch_requests (tenant_id, id) ON DELETE CASCADE
);
ALTER TABLE private.workflow_mail_outcomes ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.workflow_mail_outcomes FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- The anchored worker has already locked and validated this dispatch and
-- receipt version. Its admission decision is otherwise only a return value.
DO $patch$
DECLARE
  target regprocedure := 'private.receipt_request_work(uuid,uuid,uuid,text)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text := $old$    RETURN pg_catalog.jsonb_build_object('outcome',COALESCE(stopped,'failed'));$old$;
  revised text := $new$    IF FOUND AND stopped IS NOT NULL THEN
      INSERT INTO private.workflow_mail_outcomes (tenant_id, dispatch_id, outcome)
      VALUES (p_tenant, p_dispatch, stopped)
      ON CONFLICT DO NOTHING;
    END IF;
$new$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(body, original)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(body, original, revised || original);
END
$patch$;

-- The worker and expiry sweep share one failed_dispatch_id per version.
-- Preserve that exact failure when replaced, including one from before the
-- migration. Reserving a new request can also displace an expired lease.
CREATE FUNCTION private.preserve_receipt_dispatch_outcome()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  INSERT INTO private.workflow_mail_outcomes (tenant_id, dispatch_id, outcome)
  SELECT r.tenant_id, r.id, prior.outcome
    FROM (VALUES
      (OLD.failed_dispatch_id, 'receipt_failed', OLD.failed_dispatch_id IS DISTINCT FROM NEW.failed_dispatch_id),
      (OLD.active_dispatch_id, 'superseded', NEW.active_dispatch_id IS NOT NULL AND OLD.active_dispatch_id <> NEW.active_dispatch_id)
    ) AS prior(id, outcome, replaced)
    JOIN public.workflow_dispatch_requests AS r ON r.tenant_id = OLD.tenant_id AND r.id = prior.id
    JOIN public.posted_gifts AS g ON g.tenant_id = OLD.tenant_id AND g.id = OLD.posted_gift_id
   WHERE prior.replaced
     AND r.product_area = 'contributions'
     AND r.workflow_name = 'contributions/receipt-resend.requested'
     AND r.subject_type = 'staged_gift' AND r.subject_id = g.staged_gift_id::text
     AND r.context->>'factsId' = OLD.successor_facts_id::text
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.preserve_receipt_dispatch_outcome() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER preserve_receipt_dispatch_outcome
AFTER UPDATE OF active_dispatch_id, failed_dispatch_id ON private.receipt_reissues
FOR EACH ROW WHEN (
  (OLD.failed_dispatch_id IS NOT NULL AND OLD.failed_dispatch_id IS DISTINCT FROM NEW.failed_dispatch_id)
  OR (NEW.active_dispatch_id IS NOT NULL AND OLD.active_dispatch_id <> NEW.active_dispatch_id)
) EXECUTE FUNCTION private.preserve_receipt_dispatch_outcome();

-- The retry command locks the message and keys the dispatch by the count
-- BEFORE retrieval. Only a single step from that count identifies its result.
-- A duplicate callback may have reset the status without advancing the count.
CREATE FUNCTION private.record_attachment_retry_outcome()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO private.workflow_mail_outcomes (tenant_id, dispatch_id, outcome)
  SELECT r.tenant_id, r.id, CASE WHEN NEW.attachment_retrieval_status = 'failed'
                                 THEN 'attachments_failed' ELSE 'attachments_retrieved' END
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = NEW.tenant_id
     AND r.idempotency_key = 'inbound-email-retry/' || NEW.id::text
                            || '/attachments/attempt-' || OLD.attachment_retrieval_attempts::text
     AND r.product_area = 'email' AND r.workflow_name = 'email/inbound-email.process.requested'
     AND r.subject_type = 'email_inbound_message' AND r.subject_id = NEW.id::text
     AND r.context->>'retryKind' = 'attachments'
     AND r.status <> 'dead_letter'
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.record_attachment_retry_outcome() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER record_attachment_retry_outcome
AFTER UPDATE OF attachment_retrieval_status ON public.email_inbound_messages
FOR EACH ROW WHEN (
  NEW.id = OLD.id AND NEW.tenant_id = OLD.tenant_id
  AND NEW.attachment_retrieval_attempts::bigint = OLD.attachment_retrieval_attempts::bigint + 1
  AND (NEW.attachment_retrieval_status = 'failed'
    OR (NEW.attachment_retrieval_status IN ('available', 'none') AND NEW.attachments_retrieved_at IS NOT NULL))
) EXECUTE FUNCTION private.record_attachment_retry_outcome();

-- An old attachment callback did not identify its dispatch. Even an exact
-- count can belong to a redelivered initial event. Record the boundary once,
-- without rewriting or locking historical requests to infer their outcomes.
CREATE TABLE private.attachment_retry_capture (
  singleton boolean PRIMARY KEY CHECK (singleton),
  started_at timestamptz NOT NULL
);
ALTER TABLE private.attachment_retry_capture ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.attachment_retry_capture FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
INSERT INTO private.attachment_retry_capture VALUES (true, pg_catalog.clock_timestamp());

CREATE OR REPLACE FUNCTION public.admin_workflow_run_summaries()
RETURNS TABLE (
  dispatch_request_id UUID,
  product_area TEXT,
  workflow_name TEXT,
  subject_type TEXT,
  subject_id TEXT,
  state TEXT,
  attempts INTEGER,
  last_error_code TEXT,
  created_at TIMESTAMPTZ,
  dispatched_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  v_tenant_id := authz.current_tenant_id();
  IF v_tenant_id IS NULL
     OR (authz.assignment_holds('admin.dashboard.access')) IS NOT TRUE THEN
    RAISE EXCEPTION 'Workflow summaries require Mission Control dashboard access in the selected tenant.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    WITH recent AS (
      SELECT r.id, r.tenant_id, r.product_area, r.workflow_name,
             r.subject_type, r.subject_id, r.status, r.dispatch_attempts,
             r.last_error_code, r.created_at, r.dispatched_at,
             r.context->>'retryKind' AS retry_kind,
             CASE WHEN r.status = 'dispatched' AND r.product_area = 'identity'
                       AND r.workflow_name = 'membership/invitation.requested'
                       AND r.subject_type = 'membership_invitation'
                  THEN 'auth/' || r.tenant_id::text || '/' || r.id::text || '/auth_invitation'
             END AS invitation_key,
             CASE WHEN r.status = 'dispatched' AND r.product_area = 'contributions'
                       AND r.workflow_name = 'contributions/receipt-resend.requested'
                       AND r.subject_type = 'staged_gift'
                       AND pg_catalog.pg_input_is_valid(r.context->>'factsId', 'uuid')
                  THEN (r.context->>'factsId')::uuid
             END AS receipt_facts_id
        FROM public.workflow_dispatch_requests AS r
       WHERE r.tenant_id = v_tenant_id
       ORDER BY r.created_at DESC
       LIMIT 50
    )
    SELECT r.id,
           r.product_area,
           r.workflow_name,
           r.subject_type,
           r.subject_id,
           CASE
             WHEN r.invitation_key IS NOT NULL OR r.receipt_facts_id IS NOT NULL THEN
               CASE
                 WHEN COALESCE(invitation.status, receipt.status) IN ('sent', 'delivered') THEN 'completed'
                 -- The claim stopped this specific retry after proving the earlier send.
                 WHEN receipt.status = 'not_sent' AND receipt.error_code = 'receipt_already_accepted' THEN 'completed'
                 WHEN COALESCE(invitation.status, receipt.status) IN
                   ('bounced', 'complained', 'suppressed', 'failed', 'not_sent') THEN 'failed'
                 WHEN COALESCE(invitation.status, receipt.status) IN ('unknown', 'submitting') THEN 'processing'
                 WHEN r.invitation_key IS NOT NULL AND r.last_error_code IN
                   ('invitation_sender_unready', 'invitation_reissue_required') THEN 'failed'
                 WHEN r.receipt_facts_id IS NOT NULL AND mail.outcome = 'already_sent' THEN 'completed'
                 WHEN r.receipt_facts_id IS NOT NULL AND mail.outcome IN
                   ('receipt_failed', 'superseded', 'not_due') THEN 'failed'
                 WHEN failed_receipt.failed_dispatch_id IS NOT NULL THEN 'failed'
                 ELSE 'processing'
               END
             WHEN r.status = 'dispatched' AND saga.found THEN
               CASE saga.status
                 WHEN 'completed' THEN 'completed'
                 WHEN 'dead_letter' THEN 'dead_letter'
                 WHEN 'failed' THEN 'retrying'
                 ELSE 'processing'
               END
             WHEN r.status = 'dispatched' AND stripe.found THEN
               CASE
                 WHEN stripe.status IN ('processed', 'ignored') THEN 'completed'
                 WHEN stripe.status = 'dead_letter' THEN 'dead_letter'
                 WHEN stripe.status = 'failed' THEN 'retrying'
                 ELSE 'processing'
               END
             WHEN r.status = 'dispatched' AND inbound.found THEN
               CASE
                 WHEN r.retry_kind = 'attachments' AND inbound.support_message_id IS NOT NULL THEN
                   CASE mail.outcome
                     WHEN 'attachments_failed' THEN 'failed'
                     WHEN 'attachments_retrieved' THEN 'completed'
                     ELSE 'processing'
                   END
                 WHEN inbound.support_message_id IS NOT NULL THEN 'completed'
                 WHEN inbound.review_held THEN 'action_required'
                 WHEN inbound.body_retrieval_status = 'failed' THEN 'failed'
                 ELSE 'processing'
               END
             WHEN r.status = 'dead_letter' THEN 'dead_letter'
             WHEN r.status = 'failed' THEN 'retrying'
             WHEN r.status = 'pending' THEN 'dispatching'
             ELSE 'processing'
           END,
           r.dispatch_attempts,
           CASE
             WHEN invitation.status IN ('sent', 'delivered') THEN NULL
             WHEN r.last_error_code IS NULL AND r.status = 'dispatched'
               AND r.product_area = 'email' AND r.workflow_name = 'email/inbound-email.process.requested'
               AND r.retry_kind = 'attachments' AND inbound.support_message_id IS NOT NULL
               AND mail.outcome IS NULL
               AND r.created_at < (SELECT started_at FROM private.attachment_retry_capture)
             THEN CASE
               WHEN inbound.attachments_retrieved_at IS NOT NULL AND inbound.attachment_retrieval_status = 'available'
                 THEN 'attachment_retry_unconfirmed_available'
               WHEN inbound.attachments_retrieved_at IS NOT NULL AND inbound.attachment_retrieval_status = 'none'
                 THEN 'attachment_retry_unconfirmed_none'
               ELSE 'attachment_retry_unconfirmed'
             END
             ELSE r.last_error_code
           END,
           r.created_at,
           r.dispatched_at
      FROM recent AS r
      LEFT JOIN private.workflow_mail_outcomes AS mail
        ON mail.tenant_id = r.tenant_id AND mail.dispatch_id = r.id
      LEFT JOIN public.email_send_logs AS invitation
        ON invitation.tenant_id = r.tenant_id
       AND invitation.idempotency_key = r.invitation_key
       AND invitation.purpose = 'auth_invitation'
       AND invitation.source_kind = 'auth_request'
       AND invitation.source_id::text = r.subject_id
      -- A gift can have several copies, including a failed request and a
      -- successful replacement for the same receipt version and parent.
      LEFT JOIN LATERAL (
        SELECT l.status, l.error_code
          FROM public.email_send_logs AS l
         WHERE r.receipt_facts_id IS NOT NULL
           AND l.tenant_id = r.tenant_id
           AND l.staged_gift_id = CASE WHEN pg_catalog.pg_input_is_valid(r.subject_id, 'uuid')
                                       THEN r.subject_id::uuid END
           AND l.purpose = 'receipt'
           AND l.source_kind = 'staged_gift'
           AND l.source_id = l.staged_gift_id
           AND l.metadata->>'receipt_target' = r.receipt_facts_id::text
           AND l.metadata->>'receipt_dispatch_id' = r.id::text
         ORDER BY l.requested_at DESC, l.id DESC
         LIMIT 1
      ) AS receipt ON true
      LEFT JOIN private.receipt_reissues AS failed_receipt
        ON failed_receipt.tenant_id = r.tenant_id
       AND failed_receipt.successor_facts_id = r.receipt_facts_id
       AND failed_receipt.failed_dispatch_id = r.id
      LEFT JOIN LATERAL (
        SELECT true AS found, o.status
          FROM public.donation_saga_outbox AS o
         WHERE r.subject_type = 'donation_saga_outbox'
           AND o.tenant_id = r.tenant_id
           AND o.id::TEXT = r.subject_id
         LIMIT 1
      ) AS saga ON true
      LEFT JOIN LATERAL (
        SELECT true AS found, e.processing_status AS status
          FROM public.stripe_raw_events AS e
         WHERE r.subject_type = 'stripe_raw_event'
           AND e.tenant_id = r.tenant_id
           AND e.id::TEXT = r.subject_id
         LIMIT 1
      ) AS stripe ON true
      LEFT JOIN LATERAL (
        SELECT true AS found,
               i.support_message_id,
               i.body_retrieval_status,
               i.attachment_retrieval_status,
               i.attachments_retrieved_at,
               EXISTS (
                 SELECT 1
                   FROM public.support_inbound_routing_reviews AS v
                  WHERE v.tenant_id = i.tenant_id
                    AND v.inbound_email_id = i.id
                    AND v.status = 'pending'
               ) AS review_held
          FROM public.email_inbound_messages AS i
         WHERE r.subject_type = 'email_inbound_message'
           AND i.tenant_id = r.tenant_id
           AND i.id::TEXT = r.subject_id
         LIMIT 1
      ) AS inbound ON true
     ORDER BY r.created_at DESC;
END;
$$;

COMMIT;
