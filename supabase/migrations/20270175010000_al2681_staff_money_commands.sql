-- EXPAND-EXCEPTION: Temporary GRANT/REVOKE CREATE ON SCHEMA tenant_guard brackets creation of new tenant_guard-owned command functions; ALTER POLICY on public.workflow_dispatch_requests widens the insert allowlist by appending one OR branch for receipt resend dispatches while preserving all existing branches. issue=AL-2681
-- AL-2681 / AL-2671: staff money commands (single and bulk receipt resend,
-- 6-argument staged gift donor relink writing contribution_corrections),
-- caller-session read policies and column grants, and the tenant-scoped
-- public.staff_contributions_summary() reader.
--
-- Scope & authority:
--   1. Adds private.queue_receipt_resend (postgres-owned SECURITY INVOKER
--      helper, EXECUTE granted to tenant_guard alone) encapsulating line-based
--      intake/gift share locking, legacy and unposted refusals, receipt chain
--      review (including unknown-parent evidence via
--      private.record_receipt_non_delivery), workflow_dispatch_requests insert,
--      and audit_logs recording.
--   2. Adds tenant_guard.request_receipt_resend and public.request_receipt_resend
--      (contributions.manage_receipts) for single and linked-evidence resends.
--   3. Adds tenant_guard.request_receipt_resends and public.request_receipt_resends
--      (contributions.manage_receipts) for up to 1,000 gifts in deterministic
--      (donation_id, staged_gift_id) lock order with creator-checked replay,
--      legacy running-batch completion, per-item failure isolation, and
--      Mission Control follow-up tasks.
--   4. Adds the 6-argument tenant_guard.relink_staged_gift_donor and
--      public.relink_staged_gift_donor beside the existing 5-argument overload
--      (expand-only; 5-arg kept intact for rolling deploys), recording the
--      contribution_corrections row atomically in the same transaction.
--   5. Adds public.staff_contributions_summary() (SECURITY INVOKER, STABLE,
--      PARALLEL UNSAFE, EXECUTE to authenticated only), counting settled-but-
--      unposted line-based gifts in pending totals and excluding $0 reversed
--      or voided posted gifts from successful_count; keeps
--      public.admin_contributions_summary(uuid) intact for rolling deploys.
--   6. Widens tenant_guard_dispatch_insert_allowlist on
--      public.workflow_dispatch_requests with the contributions receipt-resend
--      branch, adds tenant_guard_isolation policies and narrow column grants on
--      contribution_corrections, contribution_operation_batches, and
--      contribution_operation_batch_items, and adds authenticated staff read
--      policies and narrow column grants on contribution_operation_audit_events,
--      contribution_receipt_delivery_policies, email_send_logs (receipt
--      purposes only), staged_gifts, contribution_corrections,
--      contribution_correction_requests, and donation_crm_links.
--
-- Locks:
--   Brief ACCESS EXCLUSIVE locks for ALTER POLICY on
--   public.workflow_dispatch_requests and CREATE POLICY on
--   public.contribution_corrections, public.contribution_operation_batches,
--   public.contribution_operation_batch_items,
--   public.contribution_operation_audit_events,
--   public.contribution_receipt_delivery_policies, and public.email_send_logs,
--   all bounded by SET LOCAL lock_timeout = '5s'. Zero table rewrites, zero
--   drops, zero breaking revokes.
--
-- Grants: docs/security/function-execute-grants/al-2681-wp8c-staff-money-commands.md.
-- Guard reach: tests/unit/acceptance/issue-2250/guard-reach/al-2681-staff-money-commands.json.
-- Rollback: rollback_20270175010000_al2681_staff_money_commands.sql.
--
-- Recovery (20270175010000):
--   Read-only check:
-- Check begins
-- SELECT
--   to_regprocedure('tenant_guard.request_receipt_resend(uuid,uuid,uuid,uuid,text,text,jsonb)') IS NOT NULL
--   AND to_regprocedure('public.request_receipt_resend(uuid,uuid,uuid,uuid,text,text,jsonb)') IS NOT NULL
--   AND to_regprocedure('tenant_guard.request_receipt_resends(uuid,text,jsonb,text,text,jsonb,jsonb,jsonb)') IS NOT NULL
--   AND to_regprocedure('public.request_receipt_resends(uuid,text,jsonb,text,text,jsonb,jsonb,jsonb)') IS NOT NULL
--   AND to_regprocedure('tenant_guard.relink_staged_gift_donor(uuid,uuid,uuid,timestamptz,text,text)') IS NOT NULL
--   AND to_regprocedure('public.relink_staged_gift_donor(uuid,uuid,uuid,timestamptz,text,text)') IS NOT NULL
--   AND to_regprocedure('private.queue_receipt_resend(tenant_guard.command_context,uuid,uuid,uuid,text,text,jsonb)') IS NOT NULL
--   AND to_regprocedure('public.staff_contributions_summary()') IS NOT NULL;
-- Check ends
--
-- Down: roll back application callers of the new RPCs and session reads first,
-- then run rollback_20270175010000_al2681_staff_money_commands.sql as the
-- migrating postgres role (or execute the block below):
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- DROP FUNCTION IF EXISTS public.staff_contributions_summary();
-- DROP FUNCTION IF EXISTS public.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text, text);
-- DROP FUNCTION IF EXISTS public.request_receipt_resends(uuid, text, jsonb, text, text, jsonb, jsonb, jsonb);
-- DROP FUNCTION IF EXISTS public.request_receipt_resend(uuid, uuid, uuid, uuid, text, text, jsonb);
-- SET LOCAL ROLE tenant_guard;
-- DROP FUNCTION IF EXISTS tenant_guard.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text, text);
-- DROP FUNCTION IF EXISTS tenant_guard.request_receipt_resends(uuid, text, jsonb, text, text, jsonb, jsonb, jsonb);
-- DROP FUNCTION IF EXISTS tenant_guard.request_receipt_resend(uuid, uuid, uuid, uuid, text, text, jsonb);
-- RESET ROLE;
-- DROP FUNCTION IF EXISTS private.queue_receipt_resend(tenant_guard.command_context, uuid, uuid, uuid, text, text, jsonb);
-- ALTER POLICY tenant_guard_dispatch_insert_allowlist
--   ON public.workflow_dispatch_requests
--   WITH CHECK (
--     (
--       (product_area = 'identity'::text)
--       AND (workflow_name = 'membership/invitation.requested'::text)
--       AND (subject_type = 'membership_invitation'::text)
--       AND (idempotency_key = ('membership/invitation/'::text || subject_id))
--       AND (status = 'pending'::text)
--       AND (context = '{}'::jsonb)
--       AND (dispatch_attempts = 0)
--     )
--     OR (
--       (product_area = 'email'::text)
--       AND (workflow_name = 'email/inbound-email.process.requested'::text)
--       AND (subject_type = 'email_inbound_message'::text)
--       AND (status = 'pending'::text)
--       AND (dispatch_attempts = 0)
--       AND (
--         (
--           (context = jsonb_build_object(
--             'retryKind', (context ->> 'retryKind'::text),
--             'requestedBy', (context ->> 'requestedBy'::text)
--           ))
--           AND ((context ->> 'retryKind'::text) = ANY (ARRAY['body'::text, 'attachments'::text]))
--           AND ((context ->> 'requestedBy'::text) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text)
--           AND (idempotency_key ~~ (((('inbound-email-retry/'::text || subject_id) || '/'::text) || (context ->> 'retryKind'::text)) || '/attempt-%'::text))
--         )
--         OR (
--           (context = jsonb_build_object(
--             'resumedByRouteId', (context ->> 'resumedByRouteId'::text)
--           ))
--           AND ((context ->> 'resumedByRouteId'::text) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text)
--           AND (idempotency_key = ((('inbound-email-route-resume/'::text || subject_id) || '/route-'::text) || (context ->> 'resumedByRouteId'::text)))
--         )
--       )
--     )
--   );
-- REVOKE SELECT (review_reason, updated_at) ON public.staged_gifts FROM authenticated;
-- REVOKE SELECT (id, tenant_id, donation_id, staged_gift_id, operation, source_surface, reason, downstream_effects, created_at) ON public.contribution_operation_audit_events FROM authenticated;
-- REVOKE SELECT (id, correction_type, created_at) ON public.contribution_corrections FROM authenticated;
-- REVOKE SELECT (id, action_type, reason, requested_by_profile_id, created_at, payload) ON public.contribution_correction_requests FROM authenticated;
-- REVOKE SELECT (allocation_id, last_error, created_at) ON public.donation_crm_links FROM authenticated;
-- REVOKE SELECT (tenant_id, default_choice, allow_defer, defer_reason_required, require_delivery_action, email_capability, pdf_capability) ON public.contribution_receipt_delivery_policies FROM authenticated;
-- REVOKE SELECT (id, tenant_id, status, purpose, staged_gift_id, source_kind, source_id, resend_of, error_code, requested_at, sent_at, recipient_kind, recipient_id) ON public.email_send_logs FROM authenticated;
-- DROP POLICY IF EXISTS "staff read contribution operation history" ON public.contribution_operation_audit_events;
-- DROP POLICY IF EXISTS "staff read receipt delivery policy" ON public.contribution_receipt_delivery_policies;
-- DROP POLICY IF EXISTS "staff read receipt deliveries" ON public.email_send_logs;
-- REVOKE INSERT (id, tenant_id, donation_id, staged_gift_id, correction_type, status, reason, source_surface, actor_profile_id, before_summary, after_summary, applied_at) ON public.contribution_corrections FROM tenant_guard;
-- REVOKE SELECT, INSERT, UPDATE ON public.contribution_operation_batches FROM tenant_guard;
-- REVOKE SELECT, INSERT, UPDATE ON public.contribution_operation_batch_items FROM tenant_guard;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.contribution_corrections;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.contribution_operation_batches;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.contribution_operation_batch_items;
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

-- =============================================================================
-- 1. Policies and narrow column grants for tenant_guard and authenticated staff
-- =============================================================================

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
    OR (
      (product_area = 'contributions'::text)
      AND (workflow_name = 'contributions/receipt-resend.requested'::text)
      AND (subject_type = 'staged_gift'::text)
      AND (status = 'pending'::text)
      AND (dispatch_attempts = 0)
      AND (
        idempotency_key ~ '^receipt-resend/single/[A-Za-z0-9:_./-]{16,200}$'::text
        OR idempotency_key ~ '^receipt-resend/batch/[A-Za-z0-9:_./-]{16,180}/[0-9]+$'::text
      )
      AND (context = jsonb_build_object(
        'donationId', (context ->> 'donationId'::text),
        'resendOf', (context -> 'resendOf'::text),
        'requestedBy', (context ->> 'requestedBy'::text)
      ))
      AND ((context ->> 'donationId'::text) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text)
      AND ((context ->> 'requestedBy'::text) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text)
      AND (
        (context -> 'resendOf'::text) = 'null'::jsonb
        OR (context ->> 'resendOf'::text) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text
      )
    )
  );

CREATE POLICY tenant_guard_isolation
  ON public.contribution_corrections
  FOR INSERT
  TO tenant_guard
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT INSERT (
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
) ON public.contribution_corrections TO tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON public.contribution_operation_batches
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT SELECT (
  id,
  tenant_id,
  operation,
  risk_level,
  source_surface,
  selection_snapshot,
  preview_snapshot,
  confirmation_snapshot,
  reason,
  status,
  execution_mode,
  total_count,
  processed_count,
  succeeded_count,
  skipped_count,
  failed_count,
  follow_up_task_count,
  created_by_profile_id,
  started_at,
  finished_at
) ON public.contribution_operation_batches TO tenant_guard;

GRANT INSERT (
  id,
  tenant_id,
  operation,
  risk_level,
  source_surface,
  selection_snapshot,
  preview_snapshot,
  confirmation_snapshot,
  reason,
  status,
  execution_mode,
  total_count,
  processed_count,
  succeeded_count,
  skipped_count,
  failed_count,
  follow_up_task_count,
  created_by_profile_id,
  started_at
) ON public.contribution_operation_batches TO tenant_guard;

GRANT UPDATE (
  status,
  execution_mode,
  processed_count,
  succeeded_count,
  skipped_count,
  failed_count,
  follow_up_task_count,
  finished_at
) ON public.contribution_operation_batches TO tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON public.contribution_operation_batch_items
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT SELECT (
  id,
  batch_id,
  tenant_id,
  record_index,
  resource_type,
  resource_id,
  donation_id,
  staged_gift_id,
  status,
  skip_reason,
  error_code,
  error_message,
  payload,
  result,
  task_id,
  processed_at
) ON public.contribution_operation_batch_items TO tenant_guard;

GRANT INSERT (
  id,
  batch_id,
  tenant_id,
  record_index,
  resource_type,
  resource_id,
  donation_id,
  staged_gift_id,
  status,
  payload,
  result
) ON public.contribution_operation_batch_items TO tenant_guard;

GRANT UPDATE (
  status,
  skip_reason,
  error_code,
  error_message,
  result,
  task_id,
  processed_at,
  updated_at
) ON public.contribution_operation_batch_items TO tenant_guard;

CREATE POLICY "staff read contribution operation history"
  ON public.contribution_operation_audit_events
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

CREATE POLICY "staff read receipt delivery policy"
  ON public.contribution_receipt_delivery_policies
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

CREATE POLICY "staff read receipt deliveries"
  ON public.email_send_logs
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
    AND purpose IN ('receipt', 'updated_receipt')
  );

GRANT SELECT (review_reason, updated_at)
  ON public.staged_gifts TO authenticated;

GRANT SELECT (
  id,
  tenant_id,
  donation_id,
  staged_gift_id,
  operation,
  source_surface,
  reason,
  downstream_effects,
  created_at
) ON public.contribution_operation_audit_events TO authenticated;

GRANT SELECT (id, correction_type, created_at)
  ON public.contribution_corrections TO authenticated;

GRANT SELECT (
  id,
  action_type,
  reason,
  requested_by_profile_id,
  created_at,
  payload
) ON public.contribution_correction_requests TO authenticated;

GRANT SELECT (allocation_id, last_error, created_at)
  ON public.donation_crm_links TO authenticated;

GRANT SELECT (
  tenant_id,
  default_choice,
  allow_defer,
  defer_reason_required,
  require_delivery_action,
  email_capability,
  pdf_capability
) ON public.contribution_receipt_delivery_policies TO authenticated;

GRANT SELECT (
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
) ON public.email_send_logs TO authenticated;

-- =============================================================================
-- 2. Shared private helper for receipt resend validation, dispatch, and audit
-- =============================================================================

CREATE FUNCTION private.queue_receipt_resend(
  p_ctx tenant_guard.command_context,
  p_donation_id uuid,
  p_staged_gift_id uuid,
  p_resend_of uuid,
  p_request_key text,
  p_source_surface text,
  p_evidence jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_donation_found_id UUID;
  v_gift RECORD;
  v_latest RECORD;
  v_has_latest BOOLEAN := FALSE;
  v_child RECORD;
  v_parent RECORD;
  v_visited UUID[] := ARRAY[]::UUID[];
  v_reconciled BOOLEAN := FALSE;
  v_idempotency_key TEXT;
  v_context JSONB;
  v_dispatch_id UUID;
  v_existing RECORD;
  v_audit_details JSONB;
BEGIN
  IF p_ctx.tenant_id IS NULL
     OR pg_catalog.current_setting('app.current_tenant_id', true) IS DISTINCT FROM p_ctx.tenant_id::TEXT THEN
    RAISE EXCEPTION 'tenant_guard: tenant context mismatch'
      USING ERRCODE = '42501';
  END IF;

  IF p_donation_id IS NULL OR p_staged_gift_id IS NULL THEN
    RAISE EXCEPTION 'receipt_resend_input_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_resend_of IS NULL AND p_evidence IS NOT NULL THEN
    RAISE EXCEPTION 'receipt_resend_evidence_requires_parent'
      USING ERRCODE = '22023';
  END IF;

  SELECT d.id
    INTO v_donation_found_id
    FROM public.donations AS d
   WHERE d.tenant_id = p_ctx.tenant_id
     AND d.id = p_donation_id
     FOR SHARE;

  IF NOT FOUND THEN
    IF private.staged_gift_is_legacy(p_ctx.tenant_id, p_staged_gift_id) THEN
      RAISE EXCEPTION 'legacy_staged_gift_refused'
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'contribution_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT g.id, g.donation_id, g.donor_id, g.status
    INTO v_gift
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = p_ctx.tenant_id
     AND g.id = p_staged_gift_id
     AND g.donation_id = p_donation_id
     FOR SHARE;

  IF NOT FOUND THEN
    IF private.staged_gift_is_legacy(p_ctx.tenant_id, p_staged_gift_id) THEN
      RAISE EXCEPTION 'legacy_staged_gift_refused'
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'contribution_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_gift.status NOT IN ('posted', 'refunded') THEN
    RAISE EXCEPTION 'unposted_line_based_receipt'
      USING ERRCODE = '23514';
  END IF;

  SELECT l.id, l.status, l.purpose, l.recipient_id, l.resend_of, l.source_id
    INTO v_latest
    FROM public.email_send_logs AS l
   WHERE l.tenant_id = p_ctx.tenant_id
     AND l.staged_gift_id = p_staged_gift_id
     AND l.purpose IN ('receipt', 'updated_receipt')
   ORDER BY l.requested_at DESC, l.id DESC
   LIMIT 1;
  v_has_latest := FOUND;

  WHILE v_has_latest LOOP
    IF v_latest.id = ANY (v_visited) THEN
      RAISE EXCEPTION 'receipt_delivery_cycle'
        USING ERRCODE = '23514';
    END IF;
    v_visited := pg_catalog.array_append(v_visited, v_latest.id);

    SELECT c.id, c.status, c.purpose, c.recipient_id, c.resend_of, c.source_id
      INTO v_child
      FROM public.email_send_logs AS c
     WHERE c.tenant_id = p_ctx.tenant_id
       AND c.staged_gift_id = p_staged_gift_id
       AND c.purpose IN ('receipt', 'updated_receipt')
       AND c.resend_of = v_latest.id
     ORDER BY c.requested_at DESC, c.id DESC
     LIMIT 1;

    IF NOT FOUND THEN
      EXIT;
    END IF;
    v_latest := v_child;
  END LOOP;

  IF p_resend_of IS NULL THEN
    IF v_has_latest THEN
      IF v_latest.status IN ('pending', 'submitting') THEN
        RETURN pg_catalog.jsonb_build_object('outcome', 'in_progress');
      END IF;
      IF v_latest.status IN ('bounced', 'complained') THEN
        RAISE EXCEPTION 'receipt_delivery_bounced'
          USING ERRCODE = '23514';
      END IF;
      IF v_latest.status = 'unknown' THEN
        RAISE EXCEPTION 'Delivery is unresolved. Review the provider outcome before sending another receipt.'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSE
    SELECT l.id, l.status, l.purpose, l.recipient_id, l.resend_of, l.source_id
      INTO v_parent
      FROM public.email_send_logs AS l
     WHERE l.tenant_id = p_ctx.tenant_id
       AND l.staged_gift_id = p_staged_gift_id
       AND l.id = p_resend_of
       AND l.purpose IN ('receipt', 'updated_receipt');

    IF NOT FOUND
       OR v_gift.donor_id IS NULL
       OR v_parent.recipient_id IS DISTINCT FROM v_gift.donor_id THEN
      RAISE EXCEPTION 'receipt_delivery_not_found'
        USING ERRCODE = 'P0002';
    END IF;

    IF v_parent.purpose = 'updated_receipt' THEN
      RAISE EXCEPTION 'corrected_receipt_file_unavailable'
        USING ERRCODE = '23514';
    END IF;

    IF NOT v_has_latest
       OR (v_latest.id <> v_parent.id AND v_latest.resend_of IS DISTINCT FROM v_parent.id) THEN
      RAISE EXCEPTION 'Reload and review the current receipt delivery before sending another copy.'
        USING ERRCODE = '40001';
    END IF;

    IF v_latest.resend_of = v_parent.id
       AND v_latest.status IN ('pending', 'submitting') THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'in_progress');
    END IF;

    IF v_parent.status IN ('pending', 'submitting') THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'in_progress');
    END IF;

    IF v_parent.status IN ('bounced', 'complained')
       OR v_latest.status IN ('bounced', 'complained') THEN
      RAISE EXCEPTION 'receipt_delivery_bounced'
        USING ERRCODE = '23514';
    END IF;

    IF p_evidence IS NOT NULL THEN
      IF v_parent.source_id IS DISTINCT FROM p_staged_gift_id THEN
        RAISE EXCEPTION 'The reviewed delivery does not belong to the current receipt.'
          USING ERRCODE = '40001';
      END IF;
      IF v_latest.resend_of = v_parent.id THEN
        RAISE EXCEPTION 'A linked resend already exists. Reload the gift to review its delivery.'
          USING ERRCODE = '40001';
      END IF;
      IF v_parent.status IS DISTINCT FROM 'unknown' THEN
        RAISE EXCEPTION 'This delivery is no longer unknown. Reload the gift.'
          USING ERRCODE = '40001';
      END IF;
      PERFORM private.record_receipt_non_delivery(
        p_ctx.tenant_id,
        p_resend_of,
        p_evidence ->> 'identifier',
        p_evidence ->> 'kind',
        p_evidence ->> 'reference',
        p_ctx.actor_id,
        p_ctx.assignment_id
      );
      v_reconciled := TRUE;
    ELSIF v_parent.status = 'unknown' THEN
      v_reconciled := public.receipt_resend_authorized(
        p_ctx.tenant_id,
        p_resend_of,
        p_staged_gift_id
      );
      IF v_reconciled IS NOT TRUE THEN
        RAISE EXCEPTION 'Delivery is unresolved. Review the provider outcome before sending another receipt.'
          USING ERRCODE = '23514';
      END IF;
    END IF;

    IF v_latest.id <> v_parent.id AND v_latest.status = 'unknown' THEN
      RAISE EXCEPTION 'Delivery is unresolved. Review the provider outcome before sending another receipt.'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  v_idempotency_key := 'receipt-resend/' || p_request_key;
  v_context := pg_catalog.jsonb_build_object(
    'donationId', p_donation_id::TEXT,
    'resendOf', p_resend_of::TEXT,
    'requestedBy', p_ctx.assignment_id::TEXT
  );

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id,
    product_area,
    workflow_name,
    subject_type,
    subject_id,
    idempotency_key,
    context
  )
  VALUES (
    p_ctx.tenant_id,
    'contributions',
    'contributions/receipt-resend.requested',
    'staged_gift',
    p_staged_gift_id::TEXT,
    v_idempotency_key,
    v_context
  )
  ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
  RETURNING id INTO v_dispatch_id;

  IF v_dispatch_id IS NULL THEN
    SELECT w.id, w.product_area, w.workflow_name, w.subject_type, w.subject_id, w.context
      INTO v_existing
      FROM public.workflow_dispatch_requests AS w
     WHERE w.tenant_id = p_ctx.tenant_id
       AND w.idempotency_key = v_idempotency_key;

    IF FOUND
       AND v_existing.product_area = 'contributions'
       AND v_existing.workflow_name = 'contributions/receipt-resend.requested'
       AND v_existing.subject_type = 'staged_gift'
       AND v_existing.subject_id = p_staged_gift_id::TEXT
       AND v_existing.context = v_context THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'replay',
        'dispatch_request_id', v_existing.id
      );
    END IF;

    RAISE EXCEPTION 'receipt_resend_key_reused'
      USING ERRCODE = '23505';
  END IF;

  v_audit_details := pg_catalog.jsonb_build_object(
    'assignment_id', p_ctx.assignment_id,
    'donation_id', p_donation_id,
    'resend_of', p_resend_of,
    'dispatch_request_id', v_dispatch_id,
    'source_surface', p_source_surface
  );
  IF p_evidence IS NOT NULL THEN
    v_audit_details := v_audit_details || pg_catalog.jsonb_build_object(
      'evidence_kind', p_evidence ->> 'kind'
    );
  END IF;

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    p_ctx.tenant_id,
    p_ctx.actor_id,
    'receipt_resend_requested',
    'staged_gift',
    p_staged_gift_id::TEXT,
    v_audit_details
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'queued',
    'tenant_id', p_ctx.tenant_id,
    'donation_id', p_donation_id,
    'staged_gift_id', p_staged_gift_id,
    'dispatch_request_id', v_dispatch_id
  );
END;
$$;

ALTER FUNCTION private.queue_receipt_resend(
  tenant_guard.command_context,
  uuid,
  uuid,
  uuid,
  text,
  text,
  jsonb
) OWNER TO postgres;

REVOKE ALL ON FUNCTION private.queue_receipt_resend(
  tenant_guard.command_context,
  uuid,
  uuid,
  uuid,
  text,
  text,
  jsonb
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION private.queue_receipt_resend(
  tenant_guard.command_context,
  uuid,
  uuid,
  uuid,
  text,
  text,
  jsonb
) TO tenant_guard;

-- =============================================================================
-- 3. tenant_guard command functions (created as tenant_guard)
-- =============================================================================

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.request_receipt_resend(
  p_tenant_id uuid,
  p_donation_id uuid,
  p_staged_gift_id uuid,
  p_resend_of uuid,
  p_request_key text,
  p_source_surface text,
  p_evidence jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_existing RECORD;
  v_context JSONB;
  v_evidence_kind TEXT;
  v_evidence_reference TEXT;
  v_evidence_identifier TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_receipts');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'contributions.manage_receipts');

  IF p_donation_id IS NULL OR p_staged_gift_id IS NULL THEN
    RAISE EXCEPTION 'receipt_resend_input_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_request_key IS NULL
     OR (p_request_key COLLATE "C" ~ '^[A-Za-z0-9:_./-]{16,200}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'receipt_resend_request_key_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_source_surface IS NULL
     OR p_source_surface NOT IN ('contribution_hub', 'donor_crm_record') THEN
    RAISE EXCEPTION 'receipt_resend_source_surface_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_evidence IS NOT NULL THEN
    IF p_resend_of IS NULL OR pg_catalog.jsonb_typeof(p_evidence) <> 'object' THEN
      RAISE EXCEPTION 'receipt_resend_evidence_invalid'
        USING ERRCODE = '22023';
    END IF;
    IF (p_evidence - 'kind' - 'reference' - 'identifier') <> '{}'::JSONB
       OR pg_catalog.jsonb_typeof(p_evidence -> 'kind') IS DISTINCT FROM 'string'
       OR pg_catalog.jsonb_typeof(p_evidence -> 'reference') IS DISTINCT FROM 'string'
       OR pg_catalog.jsonb_typeof(p_evidence -> 'identifier') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'receipt_resend_evidence_invalid'
        USING ERRCODE = '22023';
    END IF;
    v_evidence_kind := p_evidence ->> 'kind';
    v_evidence_reference := p_evidence ->> 'reference';
    v_evidence_identifier := p_evidence ->> 'identifier';
    IF v_evidence_kind NOT IN ('provider_event', 'provider_case')
       OR pg_catalog.char_length(pg_catalog.btrim(v_evidence_reference)) = 0
       OR pg_catalog.char_length(pg_catalog.btrim(v_evidence_identifier)) = 0 THEN
      RAISE EXCEPTION 'receipt_resend_evidence_invalid'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  v_context := pg_catalog.jsonb_build_object(
    'donationId', p_donation_id::TEXT,
    'resendOf', p_resend_of::TEXT,
    'requestedBy', v_ctx.assignment_id::TEXT
  );

  SELECT w.id, w.product_area, w.workflow_name, w.subject_type, w.subject_id, w.context
    INTO v_existing
    FROM public.workflow_dispatch_requests AS w
   WHERE w.tenant_id = v_ctx.tenant_id
     AND w.idempotency_key = 'receipt-resend/single/' || p_request_key;

  IF FOUND THEN
    IF v_existing.product_area = 'contributions'
       AND v_existing.workflow_name = 'contributions/receipt-resend.requested'
       AND v_existing.subject_type = 'staged_gift'
       AND v_existing.subject_id = p_staged_gift_id::TEXT
       AND v_existing.context = v_context THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'replay',
        'dispatch_request_id', v_existing.id
      );
    END IF;
    RAISE EXCEPTION 'receipt_resend_key_reused'
      USING ERRCODE = '23505';
  END IF;

  RETURN private.queue_receipt_resend(
    v_ctx,
    p_donation_id,
    p_staged_gift_id,
    p_resend_of,
    'single/' || p_request_key,
    p_source_surface,
    p_evidence
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.request_receipt_resend(
  uuid,
  uuid,
  uuid,
  uuid,
  text,
  text,
  jsonb
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION tenant_guard.request_receipt_resend(
  uuid,
  uuid,
  uuid,
  uuid,
  text,
  text,
  jsonb
) TO authenticated;

CREATE FUNCTION tenant_guard.request_receipt_resends(
  p_tenant_id uuid,
  p_batch_key text,
  p_items jsonb,
  p_reason text,
  p_source_surface text,
  p_selection jsonb,
  p_preview jsonb,
  p_confirmation jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_prev_lock_timeout TEXT;
  v_batch_key TEXT;
  v_reason TEXT;
  v_item_count INTEGER;
  v_distinct_count INTEGER;
  v_invalid_count INTEGER;
  v_selection JSONB;
  v_preview JSONB;
  v_confirmation JSONB;
  v_profile_id UUID;
  v_now TIMESTAMPTZ;
  v_batch RECORD;
  v_batch_id UUID;
  v_normalized_items JSONB;
  v_stored_items JSONB;
  v_elem RECORD;
  v_req_donation_id UUID;
  v_req_staged_gift_id UUID;
  v_fk_donation_id UUID;
  v_fk_staged_gift_id UUID;
  v_item RECORD;
  v_item_key TEXT;
  v_queue_res JSONB;
  v_item_status TEXT;
  v_skip_reason TEXT;
  v_error_code TEXT;
  v_error_message TEXT;
  v_item_result JSONB;
  v_task_id UUID;
  v_err_state TEXT;
  v_err_msg TEXT;
  v_processed_count INTEGER;
  v_succeeded_count INTEGER;
  v_skipped_count INTEGER;
  v_failed_count INTEGER;
  v_open_count INTEGER;
  v_follow_up_count INTEGER;
  v_batch_status TEXT;
  v_execution_mode TEXT;
  v_results JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_receipts');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'contributions.manage_receipts');

  v_batch_key := pg_catalog.btrim(COALESCE(p_batch_key, ''));
  IF (v_batch_key COLLATE "C" ~ '^[A-Za-z0-9:_./-]{16,180}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'contribution_batch_key_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_source_surface IS NULL
     OR p_source_surface NOT IN ('contribution_hub', 'bulk_action', 'api') THEN
    RAISE EXCEPTION 'contribution_batch_source_surface_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := pg_catalog.btrim(
    COALESCE(p_reason, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'contribution_batch_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_items IS NULL OR pg_catalog.jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'contribution_batch_items_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_item_count := pg_catalog.jsonb_array_length(p_items);
  IF (v_item_count BETWEEN 1 AND 1000) IS NOT TRUE THEN
    RAISE EXCEPTION 'contribution_batch_items_count_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_selection := COALESCE(p_selection, '{}'::JSONB);
  v_preview := COALESCE(p_preview, '{}'::JSONB);
  v_confirmation := COALESCE(p_confirmation, '{}'::JSONB);
  IF pg_catalog.jsonb_typeof(v_selection) <> 'object'
     OR pg_catalog.jsonb_typeof(v_preview) <> 'object'
     OR pg_catalog.jsonb_typeof(v_confirmation) <> 'object' THEN
    RAISE EXCEPTION 'contribution_batch_snapshots_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.count(*)::INTEGER
    INTO v_invalid_count
    FROM pg_catalog.jsonb_array_elements(p_items) AS t(elem)
   WHERE pg_catalog.jsonb_typeof(t.elem) <> 'object'
      OR pg_catalog.jsonb_typeof(t.elem -> 'donation_id') <> 'string'
      OR pg_catalog.jsonb_typeof(t.elem -> 'staged_gift_id') <> 'string'
      OR ((t.elem ->> 'donation_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE
      OR ((t.elem ->> 'staged_gift_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE;

  IF v_invalid_count > 0 THEN
    RAISE EXCEPTION 'contribution_batch_items_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.count(DISTINCT pg_catalog.lower(t.elem ->> 'donation_id') || ':' || pg_catalog.lower(t.elem ->> 'staged_gift_id'))::INTEGER
    INTO v_distinct_count
    FROM pg_catalog.jsonb_array_elements(p_items) AS t(elem);

  IF v_distinct_count <> v_item_count THEN
    RAISE EXCEPTION 'contribution_batch_duplicate_items'
      USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'donation_id', (t.elem ->> 'donation_id')::UUID::TEXT,
             'staged_gift_id', (t.elem ->> 'staged_gift_id')::UUID::TEXT
           )
           ORDER BY t.ord
         )
    INTO v_normalized_items
    FROM pg_catalog.jsonb_array_elements(p_items) WITH ORDINALITY AS t(elem, ord);

  v_prev_lock_timeout := pg_catalog.current_setting('lock_timeout', true);
  PERFORM pg_catalog.set_config('lock_timeout', '5s', true);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'receipt_resend_batch:' || v_ctx.tenant_id::TEXT || ':' || v_batch_key,
      0
    )
  );

  v_profile_id := private.caller_profile_id();
  v_now := pg_catalog.clock_timestamp();

  SELECT b.id,
         b.operation,
         b.status,
         b.execution_mode,
         b.reason,
         b.created_by_profile_id,
         b.processed_count,
         b.succeeded_count,
         b.skipped_count,
         b.failed_count,
         b.follow_up_task_count
    INTO v_batch
    FROM public.contribution_operation_batches AS b
   WHERE b.tenant_id = v_ctx.tenant_id
     AND (
       b.confirmation_snapshot ->> 'batchIdentity' = v_batch_key
       OR (
         b.confirmation_snapshot ->> 'batchIdentity' IS NULL
         AND b.confirmation_snapshot ->> 'confirmationToken' = v_batch_key
       )
     )
   ORDER BY b.started_at DESC NULLS LAST, b.id DESC
   LIMIT 1
     FOR UPDATE;

  IF FOUND THEN
    IF v_batch.created_by_profile_id IS DISTINCT FROM v_profile_id THEN
      PERFORM pg_catalog.set_config('lock_timeout', COALESCE(v_prev_lock_timeout, '0'), true);
      RAISE EXCEPTION 'contribution_batch_creator_required'
        USING ERRCODE = '42501';
    END IF;

    SELECT pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'donation_id', COALESCE(bi.donation_id, bi.resource_id)::TEXT,
               'staged_gift_id', COALESCE(bi.staged_gift_id::TEXT, NULLIF(bi.payload ->> 'stagedGiftId', ''))
             )
             ORDER BY bi.record_index
           )
      INTO v_stored_items
      FROM public.contribution_operation_batch_items AS bi
     WHERE bi.tenant_id = v_ctx.tenant_id
       AND bi.batch_id = v_batch.id;

    IF v_batch.operation IS DISTINCT FROM 'resend_receipt'
       OR COALESCE(v_batch.reason, '') IS DISTINCT FROM v_reason
       OR COALESCE(v_stored_items, '[]'::JSONB) IS DISTINCT FROM v_normalized_items THEN
      PERFORM pg_catalog.set_config('lock_timeout', COALESCE(v_prev_lock_timeout, '0'), true);
      RAISE EXCEPTION 'contribution_batch_key_reused'
        USING ERRCODE = '23505';
    END IF;

    v_batch_id := v_batch.id;

    IF v_batch.status <> 'running' THEN
      SELECT COALESCE(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'batchItemId', bi.id,
                   'contributionId', COALESCE(bi.donation_id, bi.resource_id),
                   'stagedGiftId', COALESCE(bi.staged_gift_id, NULLIF(bi.payload ->> 'stagedGiftId', '')::UUID),
                   'status', bi.status,
                   'skipReason', bi.skip_reason,
                   'errorCode', bi.error_code,
                   'dispatchRequestId', NULLIF(bi.result ->> 'dispatch_request_id', '')::UUID,
                   'taskId', bi.task_id
                 )
                 ORDER BY bi.record_index
               ),
               '[]'::JSONB
             )
        INTO v_results
        FROM public.contribution_operation_batch_items AS bi
       WHERE bi.tenant_id = v_ctx.tenant_id
         AND bi.batch_id = v_batch_id;

      PERFORM pg_catalog.set_config('lock_timeout', COALESCE(v_prev_lock_timeout, '0'), true);
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'replay',
        'batch', pg_catalog.jsonb_build_object(
          'id', v_batch.id,
          'status', v_batch.status,
          'executionMode', v_batch.execution_mode,
          'summary', pg_catalog.jsonb_build_object(
            'processed', v_batch.processed_count,
            'succeeded', v_batch.succeeded_count,
            'skipped', v_batch.skipped_count,
            'failed', v_batch.failed_count,
            'followUpTasksCreated', v_batch.follow_up_task_count
          ),
          'results', v_results
        )
      );
    END IF;
  ELSE
    v_batch_id := pg_catalog.gen_random_uuid();

    INSERT INTO public.contribution_operation_batches (
      id,
      tenant_id,
      operation,
      risk_level,
      source_surface,
      selection_snapshot,
      preview_snapshot,
      confirmation_snapshot,
      reason,
      status,
      execution_mode,
      total_count,
      processed_count,
      succeeded_count,
      skipped_count,
      failed_count,
      follow_up_task_count,
      created_by_profile_id,
      started_at
    )
    VALUES (
      v_batch_id,
      v_ctx.tenant_id,
      'resend_receipt',
      'low',
      p_source_surface,
      v_selection,
      v_preview,
      v_confirmation || pg_catalog.jsonb_build_object('batchIdentity', v_batch_key),
      v_reason,
      'running',
      'immediate',
      v_item_count,
      0,
      0,
      0,
      0,
      0,
      v_profile_id,
      v_now
    );

    FOR v_elem IN
      SELECT (t.ord - 1)::INTEGER AS idx,
             (t.elem ->> 'donation_id')::UUID AS donation_id,
             (t.elem ->> 'staged_gift_id')::UUID AS staged_gift_id
        FROM pg_catalog.jsonb_array_elements(p_items) WITH ORDINALITY AS t(elem, ord)
       ORDER BY t.ord
    LOOP
      v_req_donation_id := v_elem.donation_id;
      v_req_staged_gift_id := v_elem.staged_gift_id;
      v_fk_donation_id := NULL;
      v_fk_staged_gift_id := NULL;

      SELECT d.id
        INTO v_fk_donation_id
        FROM public.donations AS d
       WHERE d.tenant_id = v_ctx.tenant_id
         AND d.id = v_req_donation_id;

      SELECT g.id
        INTO v_fk_staged_gift_id
        FROM public.staged_gifts AS g
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.id = v_req_staged_gift_id;

      INSERT INTO public.contribution_operation_batch_items (
        id,
        batch_id,
        tenant_id,
        record_index,
        resource_type,
        resource_id,
        donation_id,
        staged_gift_id,
        status,
        payload,
        result
      )
      VALUES (
        pg_catalog.gen_random_uuid(),
        v_batch_id,
        v_ctx.tenant_id,
        v_elem.idx,
        'donation',
        v_req_donation_id,
        v_fk_donation_id,
        v_fk_staged_gift_id,
        'pending',
        pg_catalog.jsonb_build_object('stagedGiftId', v_req_staged_gift_id::TEXT),
        '{}'::JSONB
      );
    END LOOP;
  END IF;

  FOR v_item IN
    SELECT bi.id,
           bi.record_index,
           COALESCE(bi.donation_id, bi.resource_id) AS req_donation_id,
           COALESCE(bi.staged_gift_id, NULLIF(bi.payload ->> 'stagedGiftId', '')::UUID) AS req_staged_gift_id
      FROM public.contribution_operation_batch_items AS bi
     WHERE bi.tenant_id = v_ctx.tenant_id
       AND bi.batch_id = v_batch_id
       AND bi.status = 'pending'
     ORDER BY COALESCE(bi.donation_id, bi.resource_id),
              COALESCE(bi.staged_gift_id, NULLIF(bi.payload ->> 'stagedGiftId', '')::UUID),
              bi.record_index
  LOOP
    v_item_key := 'batch/' || v_batch_key || '/' || v_item.record_index::TEXT;
    v_item_status := NULL;
    v_skip_reason := NULL;
    v_error_code := NULL;
    v_error_message := NULL;
    v_item_result := '{}'::JSONB;
    v_task_id := NULL;

    BEGIN
      v_queue_res := private.queue_receipt_resend(
        v_ctx,
        v_item.req_donation_id,
        v_item.req_staged_gift_id,
        NULL,
        v_item_key,
        p_source_surface,
        NULL
      );

      IF v_queue_res ->> 'outcome' IN ('queued', 'replay') THEN
        v_item_status := 'succeeded';
        v_item_result := pg_catalog.jsonb_build_object(
          'dispatch_request_id', v_queue_res ->> 'dispatch_request_id'
        );
      ELSIF v_queue_res ->> 'outcome' = 'in_progress' THEN
        v_item_status := 'skipped';
        v_skip_reason := 'in_progress';
      ELSE
        v_item_status := 'failed';
        v_error_code := 'unexpected_outcome';
        v_error_message := 'Unexpected receipt resend outcome.';
      END IF;
    EXCEPTION
      WHEN insufficient_privilege OR lock_not_available OR deadlock_detected OR query_canceled THEN
        RAISE;
      WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS
          v_err_state = RETURNED_SQLSTATE,
          v_err_msg = MESSAGE_TEXT;

        IF v_err_state = 'P0002' THEN
          v_item_status := 'skipped';
          v_skip_reason := 'contribution_not_found';
        ELSIF v_err_state = '23514' AND v_err_msg = 'legacy_staged_gift_refused' THEN
          v_item_status := 'skipped';
          v_skip_reason := 'legacy_staged_gift_refused';
        ELSIF v_err_state = '23514' AND v_err_msg = 'unposted_line_based_receipt' THEN
          v_item_status := 'skipped';
          v_skip_reason := 'unposted_line_based_receipt';
        ELSE
          v_item_status := 'failed';
          v_error_code := COALESCE(NULLIF(v_err_msg, ''), v_err_state);
          v_error_message := v_err_msg;
        END IF;
    END;

    IF v_item_status = 'failed' THEN
      INSERT INTO public.mission_control_tasks (
        tenant_id,
        title,
        description,
        status,
        urgency,
        source_module,
        issue_type,
        created_by_profile_id,
        created_by_kind
      )
      VALUES (
        v_ctx.tenant_id,
        'Resolve bulk contribution action failure',
        COALESCE(v_error_message, v_error_code, 'Bulk receipt resend failed.'),
        'open',
        'critical',
        'contribution_operations',
        'receipt_failed',
        v_profile_id,
        'system'
      )
      RETURNING id INTO v_task_id;

      INSERT INTO public.mission_control_task_links (
        tenant_id,
        task_id,
        record_type,
        record_id,
        relationship,
        metadata
      )
      VALUES (
        v_ctx.tenant_id,
        v_task_id,
        'contribution',
        v_item.req_donation_id::TEXT,
        'bulk_action_failure',
        pg_catalog.jsonb_build_object(
          'batch_id', v_batch_id,
          'staged_gift_id', v_item.req_staged_gift_id,
          'error_code', v_error_code
        )
      );
    END IF;

    UPDATE public.contribution_operation_batch_items AS bi
       SET status = v_item_status,
           skip_reason = v_skip_reason,
           error_code = v_error_code,
           error_message = v_error_message,
           result = v_item_result,
           task_id = v_task_id,
           processed_at = pg_catalog.clock_timestamp(),
           updated_at = pg_catalog.clock_timestamp()
     WHERE bi.tenant_id = v_ctx.tenant_id
       AND bi.id = v_item.id;
  END LOOP;

  SELECT pg_catalog.count(*) FILTER (WHERE bi.status IN ('succeeded', 'skipped', 'failed'))::INTEGER,
         pg_catalog.count(*) FILTER (WHERE bi.status = 'succeeded')::INTEGER,
         pg_catalog.count(*) FILTER (WHERE bi.status = 'skipped')::INTEGER,
         pg_catalog.count(*) FILTER (WHERE bi.status = 'failed')::INTEGER,
         pg_catalog.count(*) FILTER (WHERE bi.status IN ('pending', 'running'))::INTEGER,
         pg_catalog.count(*) FILTER (WHERE bi.task_id IS NOT NULL)::INTEGER
    INTO v_processed_count,
         v_succeeded_count,
         v_skipped_count,
         v_failed_count,
         v_open_count,
         v_follow_up_count
    FROM public.contribution_operation_batch_items AS bi
   WHERE bi.tenant_id = v_ctx.tenant_id
     AND bi.batch_id = v_batch_id;

  v_batch_status := CASE
    WHEN v_open_count > 0 THEN 'running'
    WHEN v_failed_count > 0 THEN 'complete_with_issues'
    ELSE 'complete'
  END;

  UPDATE public.contribution_operation_batches AS b
     SET status = v_batch_status,
         execution_mode = CASE
           WHEN v_open_count > 0 THEN b.execution_mode
           ELSE 'immediate'
         END,
         processed_count = v_processed_count,
         succeeded_count = v_succeeded_count,
         skipped_count = v_skipped_count,
         failed_count = v_failed_count,
         follow_up_task_count = v_follow_up_count,
         finished_at = CASE
           WHEN v_open_count > 0 THEN NULL
           ELSE pg_catalog.clock_timestamp()
         END
   WHERE b.tenant_id = v_ctx.tenant_id
     AND b.id = v_batch_id
  RETURNING b.execution_mode INTO v_execution_mode;

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'receipt_resend_batch_requested',
    'contribution_operation_batch',
    v_batch_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'batch_id', v_batch_id,
      'source_surface', p_source_surface,
      'total_count', v_item_count,
      'processed_count', v_processed_count,
      'succeeded_count', v_succeeded_count,
      'skipped_count', v_skipped_count,
      'failed_count', v_failed_count,
      'follow_up_task_count', v_follow_up_count
    )
  );

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'batchItemId', bi.id,
               'contributionId', COALESCE(bi.donation_id, bi.resource_id),
               'stagedGiftId', COALESCE(bi.staged_gift_id, NULLIF(bi.payload ->> 'stagedGiftId', '')::UUID),
               'status', bi.status,
               'skipReason', bi.skip_reason,
               'errorCode', bi.error_code,
               'dispatchRequestId', NULLIF(bi.result ->> 'dispatch_request_id', '')::UUID,
               'taskId', bi.task_id
             )
             ORDER BY bi.record_index
           ),
           '[]'::JSONB
         )
    INTO v_results
    FROM public.contribution_operation_batch_items AS bi
   WHERE bi.tenant_id = v_ctx.tenant_id
     AND bi.batch_id = v_batch_id;

  PERFORM pg_catalog.set_config('lock_timeout', COALESCE(v_prev_lock_timeout, '0'), true);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', CASE WHEN v_open_count > 0 THEN 'running' ELSE 'completed' END,
    'batch', pg_catalog.jsonb_build_object(
      'id', v_batch_id,
      'status', v_batch_status,
      'executionMode', v_execution_mode,
      'summary', pg_catalog.jsonb_build_object(
        'processed', v_processed_count,
        'succeeded', v_succeeded_count,
        'skipped', v_skipped_count,
        'failed', v_failed_count,
        'followUpTasksCreated', v_follow_up_count
      ),
      'results', v_results
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.request_receipt_resends(
  uuid,
  text,
  jsonb,
  text,
  text,
  jsonb,
  jsonb,
  jsonb
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION tenant_guard.request_receipt_resends(
  uuid,
  text,
  jsonb,
  text,
  text,
  jsonb,
  jsonb,
  jsonb
) TO authenticated;

CREATE FUNCTION tenant_guard.relink_staged_gift_donor(
  p_tenant_id uuid,
  p_staged_gift_id uuid,
  p_donor_id uuid,
  p_expected_updated_at timestamptz,
  p_reason text,
  p_source_surface text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_capability_held BOOLEAN;
  v_reason TEXT;
  v_donation_id UUID;
  v_gift RECORD;
  v_gift_found BOOLEAN;
  v_donor_exists BOOLEAN;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_correction_id UUID;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  v_capability_held := 'contributions.apply_corrections' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR v_capability_held IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  v_reason := pg_catalog.btrim(
    COALESCE(p_reason, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'staged_gift_relink_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_staged_gift_id IS NULL
     OR p_donor_id IS NULL
     OR p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'staged_gift_relink_input_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_source_surface IS NULL
     OR p_source_surface NOT IN ('contribution_hub', 'donor_crm_record') THEN
    RAISE EXCEPTION 'staged_gift_relink_source_surface_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT g.donation_id
    INTO v_donation_id
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  IF NOT FOUND THEN
    IF private.staged_gift_is_legacy(v_ctx.tenant_id, p_staged_gift_id) THEN
      RAISE EXCEPTION 'legacy_staged_gift_refused'
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  PERFORM d.id
    FROM public.donations AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.id = v_donation_id
     FOR NO KEY UPDATE;

  SELECT g.id, g.donation_id, g.donor_id, g.status, g.updated_at
    INTO v_gift
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id
     FOR UPDATE;
  v_gift_found := FOUND;

  IF NOT v_gift_found THEN
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_gift.status = 'posted'
     OR EXISTS (
       SELECT 1
         FROM public.posted_gifts AS pg
        WHERE pg.tenant_id = v_ctx.tenant_id
          AND pg.staged_gift_id = p_staged_gift_id
     ) THEN
    RAISE EXCEPTION 'staged_gift_already_posted'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.status NOT IN ('received', 'needs_review') THEN
    RAISE EXCEPTION 'staged_gift_not_relinkable'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'staged_gift_stale_revision'
      USING ERRCODE = '40001';
  END IF;

  SELECT true
    INTO v_donor_exists
    FROM public.donors AS dn
   WHERE dn.tenant_id = v_ctx.tenant_id
     AND dn.id = p_donor_id;
  v_donor_exists := FOUND;

  IF v_donor_exists IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();
  v_correction_id := pg_catalog.gen_random_uuid();

  UPDATE public.donations AS d
     SET donor_id = p_donor_id,
         updated_at = v_now
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.id = v_gift.donation_id;

  UPDATE public.staged_gifts AS g
     SET donor_id = p_donor_id,
         donor_match_status = 'corrected',
         updated_at = v_now
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  INSERT INTO public.contribution_corrections (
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
  )
  VALUES (
    v_correction_id,
    v_ctx.tenant_id,
    v_gift.donation_id,
    p_staged_gift_id,
    'donor_relink',
    'applied',
    v_reason,
    p_source_surface,
    v_profile_id,
    pg_catalog.jsonb_build_object('donorId', v_gift.donor_id),
    pg_catalog.jsonb_build_object('donorId', p_donor_id),
    v_now
  );

  v_payload := pg_catalog.jsonb_build_object(
    'staged_gift_id', p_staged_gift_id,
    'donor_id', p_donor_id,
    'expected_updated_at', p_expected_updated_at AT TIME ZONE 'UTC',
    'reason', v_reason,
    'source_surface', p_source_surface
  );
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
    'hex'
  );
  v_reason_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_reason, 'UTF8')),
    'hex'
  );

  INSERT INTO public.crm_command_logs (
    tenant_id,
    actor_user_id,
    actor_profile_id,
    action,
    resource_type,
    resource_id,
    status,
    command_payload,
    result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    v_profile_id,
    'contributions.staged_gift.relink_donor',
    'staged_gift',
    p_staged_gift_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'staged_gift_id', p_staged_gift_id,
      'from_donor_id', v_gift.donor_id,
      'donor_id', p_donor_id,
      'correction_id', v_correction_id
    )
  );

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'staged_gift_donor_relinked',
    'staged_gift',
    p_staged_gift_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'from_donor_id', v_gift.donor_id,
      'to_donor_id', p_donor_id,
      'reason_sha256', v_reason_digest,
      'source_surface', p_source_surface,
      'correction_id', v_correction_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'staged_gift_id', p_staged_gift_id,
    'donation_id', v_gift.donation_id,
    'from_donor_id', v_gift.donor_id,
    'donor_id', p_donor_id,
    'updated_at', v_now,
    'correction_id', v_correction_id
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.relink_staged_gift_donor(
  uuid,
  uuid,
  uuid,
  timestamptz,
  text,
  text
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION tenant_guard.relink_staged_gift_donor(
  uuid,
  uuid,
  uuid,
  timestamptz,
  text,
  text
) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- =============================================================================
-- 4. Public SECURITY INVOKER wrappers (authenticated only)
-- =============================================================================

CREATE FUNCTION public.request_receipt_resend(
  p_tenant_id uuid,
  p_donation_id uuid,
  p_staged_gift_id uuid,
  p_resend_of uuid,
  p_request_key text,
  p_source_surface text,
  p_evidence jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.request_receipt_resend(
    p_tenant_id,
    p_donation_id,
    p_staged_gift_id,
    p_resend_of,
    p_request_key,
    p_source_surface,
    p_evidence
  );
$$;

ALTER FUNCTION public.request_receipt_resend(
  uuid,
  uuid,
  uuid,
  uuid,
  text,
  text,
  jsonb
) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.request_receipt_resend(
  uuid,
  uuid,
  uuid,
  uuid,
  text,
  text,
  jsonb
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.request_receipt_resend(
  uuid,
  uuid,
  uuid,
  uuid,
  text,
  text,
  jsonb
) TO authenticated;

CREATE FUNCTION public.request_receipt_resends(
  p_tenant_id uuid,
  p_batch_key text,
  p_items jsonb,
  p_reason text,
  p_source_surface text,
  p_selection jsonb,
  p_preview jsonb,
  p_confirmation jsonb
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.request_receipt_resends(
    p_tenant_id,
    p_batch_key,
    p_items,
    p_reason,
    p_source_surface,
    p_selection,
    p_preview,
    p_confirmation
  );
$$;

ALTER FUNCTION public.request_receipt_resends(
  uuid,
  text,
  jsonb,
  text,
  text,
  jsonb,
  jsonb,
  jsonb
) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.request_receipt_resends(
  uuid,
  text,
  jsonb,
  text,
  text,
  jsonb,
  jsonb,
  jsonb
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.request_receipt_resends(
  uuid,
  text,
  jsonb,
  text,
  text,
  jsonb,
  jsonb,
  jsonb
) TO authenticated;

CREATE FUNCTION public.relink_staged_gift_donor(
  p_tenant_id uuid,
  p_staged_gift_id uuid,
  p_donor_id uuid,
  p_expected_updated_at timestamptz,
  p_reason text,
  p_source_surface text
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.relink_staged_gift_donor(
    p_tenant_id,
    p_staged_gift_id,
    p_donor_id,
    p_expected_updated_at,
    p_reason,
    p_source_surface
  );
$$;

ALTER FUNCTION public.relink_staged_gift_donor(
  uuid,
  uuid,
  uuid,
  timestamptz,
  text,
  text
) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.relink_staged_gift_donor(
  uuid,
  uuid,
  uuid,
  timestamptz,
  text,
  text
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.relink_staged_gift_donor(
  uuid,
  uuid,
  uuid,
  timestamptz,
  text,
  text
) TO authenticated;

-- =============================================================================
-- 5. Staff contributions summary (SECURITY INVOKER, authenticated only)
-- =============================================================================

CREATE FUNCTION public.staff_contributions_summary()
RETURNS TABLE(
  total_received bigint,
  successful_count bigint,
  pending_amount bigint,
  pending_count bigint,
  average_gift numeric,
  recurring_count bigint
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  v_tenant_id := authz.current_tenant_id();
  IF v_tenant_id IS NULL OR authz.staff_read() IS NOT TRUE THEN
    RAISE EXCEPTION 'staff_contributions_summary: staff authority required'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH donation_stats AS (
    SELECT
      COALESCE(
        pg_catalog.sum(d.amount) FILTER (
          WHERE d.intake_format <> 'line_based'
            AND d.status IN ('completed', 'succeeded', 'success')
        ),
        0
      )::BIGINT AS legacy_received,
      pg_catalog.count(*) FILTER (
        WHERE d.intake_format <> 'line_based'
          AND d.status IN ('completed', 'succeeded', 'success')
      )::BIGINT AS legacy_count,
      COALESCE(
        pg_catalog.sum(d.amount) FILTER (
          WHERE (d.intake_format <> 'line_based' AND d.status IN ('pending', 'processing'))
             OR (d.intake_format = 'line_based' AND d.status = 'processing')
             OR (
               d.intake_format = 'line_based'
               AND d.status = 'completed'
               AND sg.status IN ('received', 'needs_review', 'ready_to_post')
               AND NOT EXISTS (
                 SELECT 1
                   FROM public.posted_gifts AS pg
                  WHERE pg.tenant_id = d.tenant_id
                    AND pg.donation_id = d.id
               )
             )
        ),
        0
      )::BIGINT AS pending_amount,
      pg_catalog.count(*) FILTER (
        WHERE (d.intake_format <> 'line_based' AND d.status IN ('pending', 'processing'))
           OR (d.intake_format = 'line_based' AND d.status = 'processing')
           OR (
             d.intake_format = 'line_based'
             AND d.status = 'completed'
             AND sg.status IN ('received', 'needs_review', 'ready_to_post')
             AND NOT EXISTS (
               SELECT 1
                 FROM public.posted_gifts AS pg
                WHERE pg.tenant_id = d.tenant_id
                  AND pg.donation_id = d.id
             )
           )
      )::BIGINT AS pending_count,
      pg_catalog.count(*) FILTER (
        WHERE (d.intake_format <> 'line_based' OR d.status IN ('processing', 'completed', 'failed', 'refunded'))
          AND (COALESCE(d.is_recurring, FALSE) OR d.donation_type = 'recurring')
      )::BIGINT AS recurring_count
    FROM public.donations AS d
    LEFT JOIN public.staged_gifts AS sg
      ON sg.tenant_id = d.tenant_id
     AND sg.donation_id = d.id
    WHERE d.tenant_id = v_tenant_id
  ),
  posted_per_gift AS (
    SELECT v.posted_gift_id,
           COALESCE(pg_catalog.sum(v.effective_amount_cents), 0)::BIGINT AS gift_cents
      FROM public.posted_gift_effective_lines_for_staff(NULL, NULL, NULL, NULL, NULL) AS v
     GROUP BY v.posted_gift_id
  ),
  posted_stats AS (
    SELECT COALESCE(pg_catalog.sum(p.gift_cents), 0)::BIGINT AS posted_received,
           pg_catalog.count(*) FILTER (WHERE p.gift_cents > 0)::BIGINT AS posted_count
      FROM posted_per_gift AS p
  )
  SELECT (ds.legacy_received + ps.posted_received)::BIGINT AS total_received,
         (ds.legacy_count + ps.posted_count)::BIGINT AS successful_count,
         ds.pending_amount,
         ds.pending_count,
         CASE
           WHEN (ds.legacy_count + ps.posted_count) > 0
           THEN ((ds.legacy_received + ps.posted_received)::NUMERIC / (ds.legacy_count + ps.posted_count)::NUMERIC)
           ELSE 0::NUMERIC
         END AS average_gift,
         ds.recurring_count
    FROM donation_stats AS ds
   CROSS JOIN posted_stats AS ps;
END;
$$;

ALTER FUNCTION public.staff_contributions_summary() OWNER TO postgres;

REVOKE ALL ON FUNCTION public.staff_contributions_summary()
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.staff_contributions_summary()
  TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
