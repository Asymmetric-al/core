-- LOCK-REVIEWED: issue=AL-2671 The DO block replaces the function private.receipt_request_work, whose new text writes to private.workflow_mail_outcomes. The block itself reads and locks no table.
-- AL-2671 (foundation review FR-146): two kinds of finished workflow run stop
-- being shown as running for good by public.admin_workflow_run_summaries.
--
-- 1. A receipt resend queued without a receipt version now shows the outcome of
--    its own delivery: the one that repeats the delivery it names, or else the
--    gift's first one, whose key it shares. private.receipt_request_work now
--    records in private.workflow_mail_outcomes that such a request failed, where
--    it did nothing before.
--    Such a delivery does not say which request made it, and all requests that
--    name the same one share it. So a run shows a delivery only when that was
--    opened after the request. One that failed counts for all of them, because no
--    other mail was made for any. One that was sent, or is still open, counts only
--    where no other handed over request can have made it; another request that
--    is recorded as failed cannot, unless this one is too.
--    A receipt resend that is still open a day after it was handed over, with or
--    without a receipt version, carries the code receipt_resend_unconfirmed: the
--    worker is done within minutes, an earlier refusal left no record, and a
--    delivery whose outcome is not known by then stays that way until somebody
--    looks into it. If the provider reports the outcome later, the run shows it.
-- 2. An invitation that was revoked or had expired before its email was made
--    carries the code invitation_closed_before_email: the worker mails an open
--    invitation only, so nothing is still to come from that run.
--
-- Both codes come with the state "processing", which the running release already
-- accepts with any code. The new release shows them as finished.
--
-- Both functions keep their signature, result columns, owner, grants, security,
-- volatility and search path. The first is changed in place from the definition
-- in force, and the file stops if that is not the one expected. Locks: catalog
-- only.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- block ("Unexpected definition") and changes nothing. It has committed when
-- this read-only check is true:
-- Check begins
-- SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_proc
--                 WHERE oid = pg_catalog.to_regprocedure('public.admin_workflow_run_summaries()')
--                   AND pg_catalog.strpos(prosrc, 'receipt_resend_unconfirmed') > 0)
--     AS committed;
-- Check ends
--
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'private.receipt_request_work(uuid,uuid,uuid,text)'::regprocedure;
  before CONSTANT text := $old$  IF NOT FOUND THEN RETURN '{"outcome":"inactive"}'::jsonb; END IF;
  parent := (w.context->>'resendOf')::uuid;
$old$;
  after CONSTANT text := $new$  IF NOT FOUND THEN RETURN '{"outcome":"inactive"}'::jsonb; END IF;
  IF p_failure IS NOT NULL AND NOT (w.context ? 'factsId') THEN
    INSERT INTO private.workflow_mail_outcomes (tenant_id, dispatch_id, outcome)
    VALUES (p_tenant, p_dispatch, 'receipt_failed')
    ON CONFLICT DO NOTHING;
    RETURN '{"outcome":"failed"}'::jsonb;
  END IF;
  parent := (w.context->>'resendOf')::uuid;
$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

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
             END AS receipt_facts_id,
             r.status = 'dispatched' AND r.product_area = 'contributions'
               AND r.workflow_name = 'contributions/receipt-resend.requested'
               AND r.subject_type = 'staged_gift'
               AND NOT (r.context ? 'factsId') AS unversioned_receipt,
             r.context->>'resendOf' AS resend_of,
             'donation-receipt/' || r.tenant_id::text || '/' || (r.context->>'donationId')
               || '/' || r.subject_id AS first_receipt_key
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
             WHEN r.invitation_key IS NOT NULL OR r.receipt_facts_id IS NOT NULL
               OR r.unversioned_receipt THEN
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
                 WHEN r.invitation_key IS NULL AND mail.outcome IN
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
             WHEN r.last_error_code IS NOT NULL THEN r.last_error_code
             WHEN r.invitation_key IS NOT NULL AND invitation.status IS NULL
               AND invite.minted_at IS NULL
               AND (invite.status <> 'issued' OR invite.expires_at <= pg_catalog.now())
             THEN 'invitation_closed_before_email'
             WHEN (r.unversioned_receipt OR r.receipt_facts_id IS NOT NULL)
               AND COALESCE(r.dispatched_at, r.created_at) < pg_catalog.now() - interval '1 day'
               AND (receipt.status IN ('submitting', 'unknown')
                    OR (COALESCE(receipt.status, 'pending') = 'pending' AND mail.outcome IS NULL
                        AND failed_receipt.failed_dispatch_id IS NULL))
             THEN 'receipt_resend_unconfirmed'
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
      LEFT JOIN public.membership_invitations AS invite
        ON invite.tenant_id = r.tenant_id
       AND invite.dispatch_id = r.id
       AND invite.id::text = r.subject_id
      -- A gift can have several copies, including a failed request and a
      -- successful replacement for the same receipt version and parent.
      LEFT JOIN LATERAL (
        SELECT l.status, l.error_code
          FROM public.email_send_logs AS l
         WHERE (r.receipt_facts_id IS NOT NULL OR r.unversioned_receipt)
           AND l.tenant_id = r.tenant_id
           AND l.staged_gift_id = CASE WHEN pg_catalog.pg_input_is_valid(r.subject_id, 'uuid')
                                       THEN r.subject_id::uuid END
           AND l.purpose = 'receipt'
           AND l.source_kind = 'staged_gift'
           AND l.source_id = l.staged_gift_id
           AND CASE
                 WHEN r.receipt_facts_id IS NOT NULL THEN
                   l.metadata->>'receipt_target' = r.receipt_facts_id::text
                   AND l.metadata->>'receipt_dispatch_id' = r.id::text
                 ELSE
                   NOT (l.metadata ? 'receipt_dispatch_id')
                   AND l.resend_of::text IS NOT DISTINCT FROM r.resend_of
                   AND (r.resend_of IS NOT NULL OR l.idempotency_key = r.first_receipt_key)
                   AND l.requested_at >= r.created_at
                   AND (
                     (l.status IN ('bounced', 'complained', 'suppressed', 'failed', 'not_sent')
                      AND l.error_code IS DISTINCT FROM 'receipt_already_accepted')
                     OR NOT EXISTS (
                       SELECT 1
                         FROM public.workflow_dispatch_requests AS other
                         LEFT JOIN private.workflow_mail_outcomes AS ended
                           ON ended.tenant_id = other.tenant_id
                          AND ended.dispatch_id = other.id
                          AND ended.outcome = 'receipt_failed'
                        WHERE other.tenant_id = r.tenant_id
                          AND other.subject_type = r.subject_type
                          AND other.subject_id = r.subject_id
                          AND other.workflow_name = r.workflow_name
                          AND other.status = 'dispatched'
                          AND other.id <> r.id
                          AND NOT (other.context ? 'factsId')
                          AND other.context->>'resendOf' IS NOT DISTINCT FROM r.resend_of
                          AND other.created_at <= l.requested_at
                          AND (ended.dispatch_id IS NULL OR mail.outcome IS NOT NULL)
                     )
                   )
               END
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
