-- AL-3339 ISM-21f. The account reconciliation opens one payment_account_drift
-- task when the provider's reading differs from the binding, and reuses it while
-- it is open. Nothing ever closed that task, so after the account matched again
-- the next mismatch was answered already_flagged with the old task, its old
-- date and the facts of the first mismatch.
--
-- tenant_guard.reconcile_payment_account now completes the binding's drift task
-- when a known card capability maps to the binding's status. A failed read or
-- an absent or unknown capability closes nothing. The task keeps its title,
-- description and links. It stays as it is when
--   it is in progress, assigned to a person or queue, or already closed, or
--   it records that the account was closed or its access lost, on any of its
--   links. private.ended_payment_finance_task and
--   tenant_guard.ended_payment_comparison read that evidence. A closed account
--   recorded before 20270126020000 has access_lost false, so the observed state
--   counts as well.
-- The binding and Needs Attention do not change: 20270311030000 leaves account
-- drift unprojected.
--
-- No existing row changes here; an old drift task closes at the account's next
-- matching reading. The reconciliation already holds the account row, so two
-- readings of one account still run one after the other. It now also takes the
-- task's row lock, after the account's. tenant_guard already holds UPDATE on
-- the three columns (20270169010000, 20270357364050). Replacing the function
-- locks its catalog row only. The answers are unchanged, so either worker
-- release can run with either definition.
-- Recovery. This file runs in one transaction. A second run fails with
-- "Unexpected definition of tenant_guard.reconcile_payment_account". This file
-- has committed when this read-only check is true:
-- Check begins
-- SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--   'tenant_guard.reconcile_payment_account(uuid,uuid,jsonb)'::regprocedure),
--   'A matching reading ends the mismatch') > 0 AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and version 20270357369010.
-- Down: rollback_20270357369010_al3339_drift_task_recovery.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  target regprocedure := 'tenant_guard.reconcile_payment_account(uuid,uuid,jsonb)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  needle text := $old$  IF v_target = v_binding.status THEN
    RETURN pg_catalog.jsonb_build_object($old$;
  replacement text := $new$  IF v_target = v_binding.status THEN
    -- A matching reading ends the mismatch, so the next one opens its own task.
    -- Unknown capabilities can map to pending or restricted without evidence
    -- of recovery. Keep those tasks, assignments and permanent loss records.
    UPDATE public.mission_control_tasks AS t
       SET status = 'completed',
           completed_at = pg_catalog.clock_timestamp(),
           updated_at = pg_catalog.clock_timestamp()
     WHERE t.tenant_id = p_tenant_id
       AND p_snapshot ->> 'card_payments_status' IN ('active', 'pending', 'restricted', 'unsupported')
       AND t.source_module = 'payments'
       AND t.issue_type = 'payment_account_drift'
       AND t.created_by_kind = 'system'
       AND t.status = 'open'
       AND t.assignee_profile_id IS NULL
       AND t.queue_id IS NULL
       AND EXISTS (
         SELECT 1
           FROM public.mission_control_task_links AS l
          WHERE l.tenant_id = p_tenant_id
            AND l.task_id = t.id
            AND l.record_type = 'payment_account_binding'
            AND l.record_id = v_binding.id::TEXT
            AND l.relationship = 'payment_account_drift'
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public.mission_control_task_links AS l
          WHERE l.tenant_id = p_tenant_id
            AND l.task_id = t.id
            AND (l.metadata ->> 'access_lost' = 'true'
                 OR l.metadata ->> 'observed' = 'disconnected')
       );

    RETURN pg_catalog.jsonb_build_object($new$;
BEGIN
  IF length(body) - length(replace(body, needle, '')) <> length(needle) THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE replace(body, needle, replacement);
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
