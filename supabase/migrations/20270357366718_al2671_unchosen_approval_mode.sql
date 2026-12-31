-- AL-2671 (FR-224): one approver, also for an organization that was created
-- before 20270268020000 and never chose an approval policy.
--
-- openspec/contracts/contribution-operations.md ("High-Risk Contribution Actions
-- Require A Granular Capability And Reason"): an organization that has not chosen
-- gets one_approver. Before 20270268020000 platform.provision_tenant saved
-- no_approval_required for each new organization, and that file left saved rows
-- alone.
--
-- 1. Where ownership_mode is no_approval_required and
--    private.contribution_approval_policy_was_chosen answers no, the mode becomes
--    one_approver. That function is what the settings page asks, so the page goes
--    on saying that Core set the policy up and that nobody has chosen it.
-- 2. Only ownership_mode changes. A large-gift threshold, automatic posting, a
--    category or an amount in such a row stays. So do updated_by and updated_at,
--    which name the last person who changed a setting and when.
-- 3. A chosen row keeps every value, no_approval_required included. A row whose
--    mode is separation_of_duties also stays, chosen or not: this file makes no
--    approval rule weaker.
--
-- Effect: where the mode changes, a person without the right to approve sends a
-- request instead of acting alone. Requests that wait keep waiting; nothing here
-- decides or runs one. Nothing is written to the audit history, because nobody chose.
--
-- Row security: the table forces it. postgres, which runs migrations, bypasses it.
-- The function answers only for the organization named in app.current_tenant_id, so
-- each turn names one, and the last statement of the block clears the setting.
--
-- Locks: one organization at a time, in the order of its id, the lock that
-- tenant_guard.save_contribution_approval_policy takes (key 2896), then the row. A
-- policy that a person is saving is finished first, and the question whether it was
-- chosen is asked after that. Each wait is at most five seconds.
--
-- Recovery. This file can run again: it then finds no row to change. It has
-- nothing left to do when this read-only check answers 0:
-- Check begins
--   SELECT count(*) FROM public.contribution_approval_policies AS p
--    WHERE p.ownership_mode = 'no_approval_required' AND NOT EXISTS (
--      SELECT 1 FROM public.audit_logs AS a WHERE a.tenant_id = p.tenant_id
--         AND a.resource_id = p.tenant_id::text AND a.action = 'contribution_approval_policy_set');
-- Check ends
-- Down: rollback_20270357366718_al2671_unchosen_approval_mode.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_tenant uuid;
BEGIN
  FOR v_tenant IN
    SELECT p.tenant_id
      FROM public.contribution_approval_policies AS p
     WHERE p.ownership_mode = 'no_approval_required'
     ORDER BY p.tenant_id
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_tenant::text, 2896));
    PERFORM pg_catalog.set_config('app.current_tenant_id', v_tenant::text, true);

    IF NOT private.contribution_approval_policy_was_chosen(v_tenant) THEN
      UPDATE public.contribution_approval_policies AS p
         SET ownership_mode = 'one_approver'
       WHERE p.tenant_id = v_tenant
         AND p.ownership_mode = 'no_approval_required';
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('app.current_tenant_id', '', true);
END;
$$;
COMMIT;
