-- Rollback of 20270357365520_al2555_retention_sweep.sql.
-- It refuses while a setting, a run or a finding is recorded: dropping the tables would lose the trail,
-- and a pause would be forgotten. Stop the dispatch recovery scan of the application first; without
-- these functions it only reports that the sweep could not be requested.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE
  public.imports_migration_sweep_settings,
  public.imports_migration_sweep_class_reports,
  public.imports_migration_sweep_runs,
  public.imports_migration_sweep_findings
  IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_sweep_settings)
     OR EXISTS (SELECT FROM public.imports_migration_sweep_class_reports)
     OR EXISTS (SELECT FROM public.imports_migration_sweep_runs)
     OR EXISTS (SELECT FROM public.imports_migration_sweep_findings) THEN
    RAISE EXCEPTION 'Sweep settings or runs are recorded. Keep the tables and repair forward.';
  END IF;
END;
$empty$;

-- The Workflows page as 20270357364100 left it.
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

DROP FUNCTION public.change_imports_sweep(text, text, text, integer);
DROP FUNCTION public.imports_sweep_settings();
DROP FUNCTION public.request_import_sweeps(integer);
DROP FUNCTION public.report_import_sweep_page(uuid, bigint);
DROP FUNCTION public.delete_import_sweep_artifact(uuid, bigint, text, uuid, integer);
DROP FUNCTION public.finish_import_sweep(uuid, bigint);
DROP FUNCTION platform.change_imports_sweep(text, text, text, integer);
DROP FUNCTION platform.imports_sweep_settings();
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.finish_import_sweep(uuid, uuid, bigint);
DROP FUNCTION tenant_guard.delete_import_sweep_artifact(uuid, uuid, bigint, text, uuid, integer);
DROP FUNCTION tenant_guard.report_import_sweep_page(uuid, uuid, bigint);
RESET ROLE;
DROP FUNCTION tenant_guard.hold_import_sweep(uuid, uuid, bigint);
DROP FUNCTION tenant_guard.count_undeleted_artifacts(uuid, uuid[]);
DROP FUNCTION tenant_guard.sweep_answers(uuid, text, uuid, integer, uuid);
DROP FUNCTION tenant_guard.delete_sweep_piece(uuid, text, uuid, integer);
DROP FUNCTION tenant_guard.sweep_artifact_size(uuid, text, uuid);
DROP FUNCTION tenant_guard.list_sweep_artifacts(uuid, text, uuid, integer, uuid);
DROP FUNCTION tenant_guard.sweep_sources();
DROP FUNCTION public.import_sweep_cadences();
DROP FUNCTION private.record_imports_class_reports(public.imports_migration_retention_class[]);
DROP FUNCTION private.imports_sweep_state();
DROP FUNCTION private.imports_sweep_modes();
DROP FUNCTION private.imports_deletion_date(public.imports_migration_retention_class, jsonb);
DROP FUNCTION private.imports_tenant_closed_at(uuid);
DROP FUNCTION private.imports_deletion_rule_version();

REVOKE DELETE ON TABLE
  public.imports_migration_held_rows,
  public.imports_migration_plan_decisions,
  public.imports_migration_staged_rows,
  public.imports_migration_plan_revisions,
  public.imports_migration_mapping_versions,
  public.imports_migration_imports
  FROM tenant_guard;

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL
   AND record_type IN (
     'imports_migration_sweep_settings',
     'imports_migration_sweep_class_reports',
     'imports_migration_sweep_runs',
     'imports_migration_sweep_findings'
   );

DROP TABLE public.imports_migration_sweep_findings;
DROP TABLE public.imports_migration_sweep_runs;
DROP TABLE public.imports_migration_sweep_class_reports;
DROP TABLE public.imports_migration_sweep_settings;

NOTIFY pgrst, 'reload schema';
COMMIT;
