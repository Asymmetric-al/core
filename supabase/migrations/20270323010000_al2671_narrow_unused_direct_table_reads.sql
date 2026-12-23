-- EXPAND-EXCEPTION: no caller in the running release or in this one reads the removed policy branches or the columns left out of the grants issue=AL-2671
--
-- AL-2671: remove unused direct-table read branches and align column grants
-- with the gated readers.
--
-- 1. "donations owner or staff select" and "donor activities owner or staff
--    select" keep the staff read. Donors and missionaries read their gifts and
--    activity through public.donor_own_* and public.missionary_own_*.
-- 2. "donor pledges owner or staff select" keeps the staff read and the
--    missionary read, which the missionary workspace uses. Donors read their
--    pledges through public.donor_own_pledges.
-- 3. posted_gifts and donor_pledges grant authenticated a column list instead
--    of the whole table, because a table grant overrides a column revoke. The
--    lists leave out posted_gifts.donor_id and
--    donor_pledges.stripe_payment_method_id.
-- 4. gift_receipt_facts already grants a column list; donor_id,
--    donor_legal_name and donor_address leave it.
--
-- The policies keep their names. No row, function, or grant of another role
-- changes. A column added to one of these tables later needs its own grant.
--
-- Locks: ALTER POLICY takes ACCESS EXCLUSIVE on its table for a catalog
-- change; no row is read or written. lock_timeout = '5s' stops rather than
-- queue behind traffic.
--
-- Recovery. A second run does not fail: every statement sets the same policy
-- text or grant again, so after a run lost between its COMMIT and its ledger
-- row a fresh dispatch is safe. This file has committed when this read-only
-- check is true (false, never an error, before it has):
-- Check begins
--   SELECT
--     NOT EXISTS (
--       SELECT 1
--         FROM (VALUES
--           ('public.posted_gifts', 'donor_id'),
--           ('public.donor_pledges', 'stripe_payment_method_id'),
--           ('public.gift_receipt_facts', 'donor_id'),
--           ('public.gift_receipt_facts', 'donor_legal_name'),
--           ('public.gift_receipt_facts', 'donor_address')
--         ) AS c(relation, col)
--        WHERE pg_catalog.has_column_privilege('authenticated', c.relation, c.col, 'SELECT')
--     )
--     AND NOT EXISTS (
--       SELECT 1
--         FROM pg_catalog.pg_policies AS p
--        WHERE p.schemaname = 'public'
--          AND (p.tablename, p.policyname) IN (
--            ('donations', 'donations owner or staff select'),
--            ('donor_activities', 'donor activities owner or staff select'),
--            ('donor_pledges', 'donor pledges owner or staff select'))
--          AND (p.qual LIKE '%''donor''%'
--            OR (p.tablename <> 'donor_pledges' AND p.qual LIKE '%''missionary''%'))
--     ) AS committed;
-- Check ends
-- To repair the ledger instead, follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing", with this check and
-- this file's version, 20270323010000.
--
-- Down: rollback_20270323010000_al2671_narrow_unused_direct_table_reads.sql
-- restores the policies as 20261127040000 wrote them and the earlier grants.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER POLICY "donations owner or staff select" ON public.donations
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read()));

ALTER POLICY "donor activities owner or staff select" ON public.donor_activities
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read()));

ALTER POLICY "donor pledges owner or staff select" ON public.donor_pledges
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (
      (SELECT authz.staff_read())
      OR (
        (SELECT authz.assignment_is('missionary'::authz.membership_role))
        AND missionary_id IN (SELECT authz.caller_missionary_ids())
      )
    )
  );

REVOKE SELECT ON public.posted_gifts FROM authenticated;
GRANT SELECT (
  id, tenant_id, donation_id, staged_gift_id, source_occurrence_key,
  posting_kind, legal_entity_id, payment_account_binding_id, is_anonymous,
  amount, fee_cover_amount_cents, currency, gift_date, site_id, entry_surface,
  source_code_id, recorded_outside_asym, import_batch_id, receipt_eligibility,
  receipt_ineligibility_reason, posted_by_mode, posted_by_user_id,
  posted_by_assignment_id, auto_posting_policy_version, posted_at, created_at,
  gift_date_time_zone
) ON public.posted_gifts TO authenticated;

REVOKE SELECT ON public.donor_pledges FROM authenticated;
GRANT SELECT (
  id, donor_id, amount, frequency, status, start_date, end_date,
  next_payment_date, total_paid, total_expected, payments_completed,
  payments_remaining, payment_method, created_at, updated_at, tenant_id,
  missionary_id, fund_id, currency, stripe_subscription_id, retry_count,
  last_charge_at, next_charge_at, billing_day_of_month, billing_timezone,
  last_charge_attempt, failed_charge_count, pause_reason, paused_at
) ON public.donor_pledges TO authenticated;

REVOKE SELECT (donor_id, donor_legal_name, donor_address)
  ON public.gift_receipt_facts FROM authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
