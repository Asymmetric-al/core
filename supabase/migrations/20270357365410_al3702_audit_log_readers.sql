-- EXPAND-EXCEPTION: The REVOKE takes the grant on the whole table from authenticated, and the same transaction grants the six columns back that the running release selects and filters by. Its one read with a person's own session is the history on the page of a gift, which asks for exactly the three actions the policy still admits. issue=AL-3702
--
-- AL-3702: staff read the audit log only through Core's own pages and
-- functions, with one exception for now. Three kinds of gift history rows stay
-- readable directly, because the release now in production reads them that way.
-- Their details hold record IDs, a receipt number, codes and digests, no names
-- and no amounts. A later slice closes them after the next production release.
--
-- 1. The staff policy on public.audit_logs becomes a closed list. A person
--    reads a row directly only when it is of one of three kinds
--    (staged_gift_posted, staged_gift_donor_relinked,
--    receipt_resend_requested), and only with admin.gifts.manage, the right
--    the page of a gift asks for. That person reads every row of these kinds
--    in the organization, with its details, not only what the page shows.
--    Every other action, and every one added later, is refused without
--    anybody having to name it here.
-- 2. authenticated holds SELECT on six columns instead of the whole table:
--    id, tenant_id, action, details, created_at and resource_id. A column
--    added later is not readable.
--
-- What people see of the log otherwise comes through functions with their own
-- rules, such as public.staff_gift_command_history. Those run as their owner
-- and are not touched. Neither are the writers: the policy and the INSERT of
-- tenant_guard, and the rights of service_role, stay as they are. No row
-- changes.
--
-- What is left for a later migration: revoke these six columns and drop the
-- policy. It may merge only when the release that runs in production contains
-- commit cfa06a9959, which reads the history of a gift through
-- public.staff_gift_command_history. Until then the running release reads the
-- three actions with the person's own session, and a full revoke would break
-- the page of a gift between the migration and the new app.
--
-- Locks: ALTER POLICY takes ACCESS EXCLUSIVE on public.audit_logs for a
-- catalog change. No row is read or written. lock_timeout = '5s' stops rather
-- than queue behind traffic.
--
-- Recovery. A second run does not fail: every statement sets the same policy
-- text and the same grant again, so after a run that was lost between its
-- COMMIT and its ledger row a fresh dispatch is safe. This file has committed
-- when this read-only check is true:
-- Check begins
-- SELECT NOT pg_catalog.has_table_privilege('authenticated', 'public.audit_logs', 'SELECT')
--        AND EXISTS (
--          SELECT 1 FROM pg_catalog.pg_policies AS p
--           WHERE p.schemaname = 'public'
--             AND p.tablename = 'audit_logs'
--             AND p.policyname = 'authz staff tenant select audit_logs'
--             AND p.qual LIKE '%admin.gifts.manage%') AS committed;
-- Check ends
--
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER POLICY "authz staff tenant select audit_logs" ON public.audit_logs
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
    AND (SELECT authz.assignment_holds('admin.gifts.manage'))
    AND action IN (
      'staged_gift_posted',
      'staged_gift_donor_relinked',
      'receipt_resend_requested'
    )
  );

REVOKE SELECT ON public.audit_logs FROM authenticated;
GRANT SELECT (id, tenant_id, action, details, created_at, resource_id)
  ON public.audit_logs TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
