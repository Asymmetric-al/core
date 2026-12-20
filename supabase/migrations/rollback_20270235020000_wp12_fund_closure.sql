-- AL-2685. Stop monthly intake first. With commitments, repair forward.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $$
BEGIN
  IF EXISTS (SELECT FROM public.recurring_groups) THEN
    RAISE EXCEPTION 'Monthly gifts exist. Keep the fund closure guard and repair forward.'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP TRIGGER require_settled_fund_commitments ON public.funds;
DROP FUNCTION private.require_settled_fund_commitments();
DROP INDEX public.recurring_invoices_unsettled_by_group;
DROP INDEX public.recurring_cohorts_group;
DROP INDEX public.recurring_lines_fund_groups;
COMMIT;
