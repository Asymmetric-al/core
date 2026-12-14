-- Companion rollback for 20270175010000_al2681_staff_money_commands.sql (AL-2681 / AL-2671).
-- Run only after rolling back application builds that call
-- public.request_receipt_resend, public.request_receipt_resends,
-- 6-argument public.relink_staged_gift_donor, public.staff_contributions_summary(),
-- or the staff session reads on contribution_operation_audit_events,
-- contribution_receipt_delivery_policies, email_send_logs, and newly granted columns.
-- Recovery note: pause releases/rebuilds, verify schema vs ledger drift, and
-- remove 20270175010000 from supabase_migrations.schema_migrations only when it
-- is still the newest recorded entry (otherwise stop and repair forward) before
-- redispatching db push.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.staff_contributions_summary();
DROP FUNCTION IF EXISTS public.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text, text);
DROP FUNCTION IF EXISTS public.request_receipt_resends(uuid, text, jsonb, text, text, jsonb, jsonb, jsonb);
DROP FUNCTION IF EXISTS public.request_receipt_resend(uuid, uuid, uuid, uuid, text, text, jsonb);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION IF EXISTS tenant_guard.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text, text);
DROP FUNCTION IF EXISTS tenant_guard.request_receipt_resends(uuid, text, jsonb, text, text, jsonb, jsonb, jsonb);
DROP FUNCTION IF EXISTS tenant_guard.request_receipt_resend(uuid, uuid, uuid, uuid, text, text, jsonb);
RESET ROLE;

DROP FUNCTION IF EXISTS private.queue_receipt_resend(tenant_guard.command_context, uuid, uuid, uuid, text, text, jsonb);

ALTER POLICY tenant_guard_dispatch_insert_allowlist
  ON public.workflow_dispatch_requests
  WITH CHECK (
    (
      (product_area = 'identity'::text)
      AND (workflow_name = 'membership/invitation.requested'::text)
      AND (subject_type = 'membership_invitation'::text)
      AND (idempotency_key = ('membership/invitation/'::text || subject_id))
      AND (status = 'pending'::text)
      AND (context = '{}'::jsonb)
      AND (dispatch_attempts = 0)
    )
    OR (
      (product_area = 'email'::text)
      AND (workflow_name = 'email/inbound-email.process.requested'::text)
      AND (subject_type = 'email_inbound_message'::text)
      AND (status = 'pending'::text)
      AND (dispatch_attempts = 0)
      AND (
        (
          (context = jsonb_build_object(
            'retryKind', (context ->> 'retryKind'::text),
            'requestedBy', (context ->> 'requestedBy'::text)
          ))
          AND ((context ->> 'retryKind'::text) = ANY (ARRAY['body'::text, 'attachments'::text]))
          AND ((context ->> 'requestedBy'::text) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text)
          AND (idempotency_key ~~ (((('inbound-email-retry/'::text || subject_id) || '/'::text) || (context ->> 'retryKind'::text)) || '/attempt-%'::text))
        )
        OR (
          (context = jsonb_build_object(
            'resumedByRouteId', (context ->> 'resumedByRouteId'::text)
          ))
          AND ((context ->> 'resumedByRouteId'::text) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text)
          AND (idempotency_key = ((('inbound-email-route-resume/'::text || subject_id) || '/route-'::text) || (context ->> 'resumedByRouteId'::text)))
        )
      )
    )
  );

REVOKE SELECT (review_reason, updated_at)
  ON public.staged_gifts FROM authenticated;

REVOKE SELECT (
  id,
  tenant_id,
  donation_id,
  staged_gift_id,
  operation,
  source_surface,
  reason,
  downstream_effects,
  created_at
) ON public.contribution_operation_audit_events FROM authenticated;

REVOKE SELECT (id, correction_type, created_at)
  ON public.contribution_corrections FROM authenticated;

REVOKE SELECT (
  id,
  action_type,
  reason,
  requested_by_profile_id,
  created_at,
  payload
) ON public.contribution_correction_requests FROM authenticated;

REVOKE SELECT (allocation_id, last_error, created_at)
  ON public.donation_crm_links FROM authenticated;

REVOKE SELECT (
  tenant_id,
  default_choice,
  allow_defer,
  defer_reason_required,
  require_delivery_action,
  email_capability,
  pdf_capability
) ON public.contribution_receipt_delivery_policies FROM authenticated;

REVOKE SELECT (
  id,
  tenant_id,
  status,
  purpose,
  staged_gift_id,
  source_kind,
  source_id,
  resend_of,
  error_code,
  requested_at,
  sent_at,
  recipient_kind,
  recipient_id
) ON public.email_send_logs FROM authenticated;

DROP POLICY IF EXISTS "staff read contribution operation history"
  ON public.contribution_operation_audit_events;
DROP POLICY IF EXISTS "staff read receipt delivery policy"
  ON public.contribution_receipt_delivery_policies;
DROP POLICY IF EXISTS "staff read receipt deliveries"
  ON public.email_send_logs;

REVOKE INSERT (
  id,
  tenant_id,
  donation_id,
  staged_gift_id,
  correction_type,
  status,
  reason,
  source_surface,
  actor_profile_id,
  before_summary,
  after_summary,
  applied_at
) ON public.contribution_corrections FROM tenant_guard;

REVOKE SELECT, INSERT, UPDATE
  ON public.contribution_operation_batches FROM tenant_guard;
REVOKE SELECT, INSERT, UPDATE
  ON public.contribution_operation_batch_items FROM tenant_guard;

DROP POLICY IF EXISTS tenant_guard_isolation
  ON public.contribution_corrections;
DROP POLICY IF EXISTS tenant_guard_isolation
  ON public.contribution_operation_batches;
DROP POLICY IF EXISTS tenant_guard_isolation
  ON public.contribution_operation_batch_items;

NOTIFY pgrst, 'reload schema';

COMMIT;
