-- AL-3339 ISM-30. Staff can record a stop on a monthly gift whose payment
-- account Core no longer controls.
-- EXPAND-EXCEPTION: revoke only the temporary CREATE privilege used to replace a tenant_guard function. issue=AL-3339
--
-- A disconnected payment account can keep charging the donor, and Core makes
-- no call on it. tenant_guard.cancel_recurring_staff refused every
-- commitment whose cohort is not managed, so a guest's gift, or one hidden
-- from the donor, had no stop anywhere in the product once its account
-- disconnected. Its body is replaced whole; its signature, marks, owner and
-- grants are unchanged.
--
-- On a cohort in control_lost, or one whose binding is disconnected, the
-- command records the stop as the donor path does: the gift becomes
-- stop_pending with the staff reason, Core's scheduled occurrences are
-- cancelled, and the one cancel_subscription operation keyed
-- rec:<group>:cancel is written parked with park_reason
-- binding_disconnected, so no worker sends it to the lost account. The
-- answer's outcome is stop_recorded. A repeat returns that operation. A
-- commitment never reads as cancelled before the provider confirms, and
-- control is never restored here: reconnecting opens a new binding version
-- and releasing a cohort waits for reconciliation. A quarantined cohort is
-- still refused with 55000, and a stop_pending gift on a lost account whose
-- latest cancellation is not parked for the disconnection is still refused
-- with 55000. Every managed path is unchanged.
--
-- Locks: none beyond replacing one function body. No row is rewritten.
--
-- Down: rollback_20270311010000_al3339_ism30_staff_record_stop.sql restores
-- the refusing body of 20270234010000. Stops already recorded stay
-- stop_pending with their parked request.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.cancel_recurring_staff(p_tenant uuid, p_group uuid, p_reason text, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason text;
  v_group public.recurring_groups;
  v_cohort public.recurring_cohorts;
  v_idem text;
  v_sub text;
  v_seq bigint;
  v_params jsonb;
  v_op uuid;
  v_latest public.recurring_provider_ops;
  v_record_only boolean;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, 'contributions.apply_corrections');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'contributions.apply_corrections');
  v_reason := pg_catalog.btrim(p_reason);

  IF p_group IS NULL OR p_rev IS NULL THEN
    RAISE EXCEPTION 'recurring_cancel_input_invalid' USING ERRCODE = '22023';
  END IF;

  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'recurring_cancel_reason_invalid' USING ERRCODE = '22023';
  END IF;

  IF p_key IS NULL OR (p_key COLLATE "C" ~ '^[A-Za-z0-9:_./-]{16,200}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'recurring_cancel_key_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT g.* INTO v_group
    FROM public.recurring_groups AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_group
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'recurring_group_not_found' USING ERRCODE = 'P0002';
  END IF;

  v_idem := 'rec:' || v_group.id::text || ':cancel';

  IF v_group.commitment_status IN ('cancelled', 'not_started') THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'already_ended', 'group_id', v_group.id, 'status', v_group.commitment_status,
      'revision', v_group.commitment_revision, 'op_id', NULL);
  END IF;

  IF v_group.commitment_status = 'stop_pending' THEN
    SELECT c.* INTO v_cohort
      FROM public.recurring_cohorts AS c
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.group_id = v_group.id
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT 1
       FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'recurring_control_lost' USING ERRCODE = '55000';
    END IF;

    IF NOT v_cohort.livemode AND (v_cohort.ctrl_state = 'control_lost' OR EXISTS (
         SELECT FROM public.payment_account_bindings AS b
          WHERE b.tenant_id = v_ctx.tenant_id AND b.id = v_cohort.binding_id AND b.status = 'disconnected')) THEN
      SELECT o.* INTO v_latest
        FROM public.recurring_provider_ops AS o
       WHERE o.tenant_id = v_ctx.tenant_id
         AND o.cohort_id = v_cohort.id
         AND o.request_kind = 'cancel_subscription'
       ORDER BY o.cohort_seq DESC
       LIMIT 1;

      IF v_latest.id IS NULL OR v_latest.status <> 'parked'
         OR v_latest.park_reason IS DISTINCT FROM 'binding_disconnected' THEN
        RAISE EXCEPTION 'recurring_cancel_unsendable' USING ERRCODE = '55000';
      END IF;

      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'stop_recorded', 'group_id', v_group.id, 'status', v_group.commitment_status,
        'revision', v_group.commitment_revision, 'op_id', v_latest.id);
    END IF;

    v_op := private.recurring_resend_cancel(v_ctx.tenant_id, v_cohort.id);

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'already_stopping', 'group_id', v_group.id, 'status', v_group.commitment_status,
      'revision', v_group.commitment_revision, 'op_id', v_op);
  END IF;

  IF v_group.commitment_revision <> p_rev THEN
    RAISE EXCEPTION 'stale_recurring_revision' USING ERRCODE = '40001';
  END IF;

  SELECT c.* INTO v_cohort
    FROM public.recurring_cohorts AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.group_id = v_group.id
   ORDER BY c.created_at DESC, c.id DESC
   LIMIT 1
     FOR UPDATE;

  IF NOT FOUND OR v_cohort.ctrl_state NOT IN ('managed', 'control_lost') OR v_cohort.livemode THEN
    RAISE EXCEPTION 'recurring_control_lost' USING ERRCODE = '55000';
  END IF;

  -- The lost account can still charge the donor. Record the stop and keep
  -- its provider request parked so that nothing is sent to that account.
  v_record_only := v_cohort.ctrl_state = 'control_lost' OR EXISTS (
    SELECT FROM public.payment_account_bindings AS b
     WHERE b.tenant_id = v_ctx.tenant_id AND b.id = v_cohort.binding_id AND b.status = 'disconnected');

  SELECT l.sub_id INTO v_sub
    FROM public.recurring_execution_legs AS l
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.cohort_id = v_cohort.id
     AND l.is_current
     AND l.sub_id IS NOT NULL
   ORDER BY l.leg_index DESC
   LIMIT 1;

  IF v_sub IS NULL THEN
    RAISE EXCEPTION 'recurring_subscription_not_started' USING ERRCODE = '55000';
  END IF;

  SELECT COALESCE(pg_catalog.max(o.cohort_seq), 0) + 1 INTO v_seq
    FROM public.recurring_provider_ops AS o
   WHERE o.tenant_id = v_ctx.tenant_id
     AND o.cohort_id = v_cohort.id;

  v_params := pg_catalog.jsonb_build_object('subscription', v_sub, 'invoice_now', false, 'prorate', false);

  INSERT INTO public.recurring_provider_ops (
    tenant_id, group_id, cohort_id, cohort_seq, binding_id, provider_account_id, livemode,
    request_kind, idem_key, key_digest, req_params, req_digest, status, attempts, max_attempts,
    next_at, unknown_out, park_reason, parked_at)
  VALUES (
    v_ctx.tenant_id, v_group.id, v_cohort.id, v_seq, v_cohort.binding_id, v_cohort.provider_account_id,
    v_cohort.livemode, 'cancel_subscription', v_idem,
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to('staff_cancel:' || p_key, 'UTF8')), 'hex'),
    v_params,
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_params::text, 'UTF8')), 'hex'),
    CASE WHEN v_record_only THEN 'parked' ELSE 'queued' END, 0, 8, pg_catalog.now(), false,
    CASE WHEN v_record_only THEN 'binding_disconnected' END,
    CASE WHEN v_record_only THEN pg_catalog.clock_timestamp() END)
  ON CONFLICT (tenant_id, idem_key) DO NOTHING
  RETURNING id INTO v_op;

  IF v_op IS NULL THEN
    SELECT o.id INTO v_op
      FROM public.recurring_provider_ops AS o
     WHERE o.tenant_id = v_ctx.tenant_id
       AND o.idem_key = v_idem;
  END IF;

  UPDATE public.recurring_occurrences AS r
     SET status = 'cancelled', updated_at = pg_catalog.now()
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.status = 'scheduled'
     AND r.cohort_id IN (
       SELECT c.id FROM public.recurring_cohorts AS c
        WHERE c.tenant_id = v_ctx.tenant_id AND c.group_id = v_group.id);

  UPDATE public.recurring_groups AS g
     SET commitment_status = 'stop_pending',
         cancel_at = pg_catalog.now(),
         cancel_kind = 'staff',
         cancel_user_id = v_ctx.actor_id,
         cancel_reason = v_reason,
         commitment_revision = g.commitment_revision + 1,
         updated_at = pg_catalog.now()
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = v_group.id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', CASE WHEN v_record_only THEN 'stop_recorded' ELSE 'stop_requested' END,
    'group_id', v_group.id, 'status', 'stop_pending',
    'revision', v_group.commitment_revision + 1, 'op_id', v_op);
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';
COMMIT;
