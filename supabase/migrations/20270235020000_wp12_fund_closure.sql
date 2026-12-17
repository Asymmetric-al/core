-- AL-2685 / AL-2671. Keep an organization fund open until monthly collection
-- has stopped and collected payments have been allocated.
-- Expand only. No changes to existing commands, grants or payment records.
-- Locks: SHARE for the indexes on the new monthly tables before checkout
-- ships, then SHARE ROW EXCLUSIVE on funds to install the trigger.
-- Wait at most five seconds for a lock.
--
-- Read-only check:
-- Check begins
-- SELECT EXISTS (
--   SELECT FROM pg_catalog.pg_trigger
--    WHERE tgrelid = 'public.funds'::regclass
--      AND tgname = 'require_settled_fund_commitments' AND tgenabled = 'O'
--      AND tgfoid = 'private.require_settled_fund_commitments()'::regprocedure
-- ) AND NOT has_function_privilege('authenticated', 'private.require_settled_fund_commitments()', 'EXECUTE');
-- Check ends
-- Expected: true.
--
-- Down: stop monthly intake first. Before any commitments exist, run
-- rollback_20270235020000_wp12_fund_closure.sql as the migrating role.
-- Once monthly gifts exist, keep the guard and repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE INDEX recurring_lines_fund_groups ON public.recurring_lines
  (tenant_id, fund_id, group_id) WHERE fund_id IS NOT NULL;
CREATE INDEX recurring_cohorts_group ON public.recurring_cohorts (tenant_id, group_id);
CREATE INDEX recurring_invoices_unsettled_by_group ON public.recurring_invoices
  (tenant_id, group_id) WHERE invoice_status IN ('draft', 'open', 'payment_failed', 'reconciliation_needed');

-- Monthly checkout holds FOR SHARE on each eligible fund through insertion.
-- The close command takes FOR UPDATE first. A fresh snapshot after waiting
-- sees the committed intake, including every line of a split commitment.
CREATE FUNCTION private.require_settled_fund_commitments()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  -- A confirmed stop ends future charges, not the need to allocate money
  -- already collected. Keep every original destination available for review.
  IF EXISTS (
    SELECT FROM public.recurring_lines r
    JOIN public.recurring_invoices i ON i.tenant_id = r.tenant_id AND i.group_id = r.group_id
    JOIN public.recurring_invoice_cases c ON c.tenant_id = i.tenant_id AND c.inv_row_id = i.id
    WHERE r.tenant_id = OLD.tenant_id AND r.fund_id = OLD.id
      AND i.invoice_status = 'reconciliation_needed' AND i.donation_id IS NULL
      AND c.resolved_at IS NULL AND c.paid_cents > 0
  ) THEN
    RAISE EXCEPTION 'Allocate the money collected for this fund in monthly gift review before closing it.'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT FROM public.recurring_lines r
    JOIN public.recurring_groups g ON g.tenant_id = r.tenant_id AND g.id = r.group_id
    LEFT JOIN public.recurring_cohorts c ON c.tenant_id = g.tenant_id AND c.group_id = g.id
    LEFT JOIN public.recurring_execution_legs l ON l.tenant_id = c.tenant_id AND l.cohort_id = c.id
    LEFT JOIN public.recurring_provider_ops o
      ON o.tenant_id = c.tenant_id AND o.cohort_id = c.id AND o.group_id = g.id
     AND o.request_kind = 'create_subscription'
    WHERE r.tenant_id = OLD.tenant_id AND r.fund_id = OLD.id
      AND (
        g.commitment_status NOT IN ('cancelled', 'not_started')
        OR o.unknown_out OR o.status IN ('queued', 'sending', 'retry_wait', 'parked')
        -- A local end can also mean unpaid. Require a terminal subscription
        -- or affirmative evidence that the create had no effect.
        OR (CASE WHEN l.sub_id IS NOT NULL
              THEN l.p_status IN ('canceled', 'incomplete_expired')
              ELSE g.commitment_status = 'not_started' AND l.p_status IS NULL
                   AND o.status IN ('refused', 'dead_letter', 'abandoned')
            END) IS NOT TRUE
        OR EXISTS (
          SELECT FROM public.recurring_invoices i
           WHERE i.tenant_id = g.tenant_id AND i.group_id = g.id
             AND i.invoice_status IN ('draft', 'open', 'payment_failed')
             AND i.due_cents > i.paid_cents
        )
      )
  ) THEN
    RAISE EXCEPTION 'This fund is still open. Contact the donors about their monthly gifts and confirm that future charges have stopped before closing it.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.require_settled_fund_commitments()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER require_settled_fund_commitments
  BEFORE UPDATE OF is_active ON public.funds
  FOR EACH ROW WHEN (OLD.fund_kind = 'organization' AND OLD.is_active AND NEW.is_active IS NOT TRUE)
  EXECUTE FUNCTION private.require_settled_fund_commitments();
COMMIT;
