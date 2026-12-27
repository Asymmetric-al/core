-- Rollback for 20270268112000_al3569_permanent_money_records.sql
-- service_role may delete rows of the six tables again. TRUNCATE is not given
-- back: service_role did not hold it before that file ran (20261126190000).

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT DELETE ON TABLE
  public.contribution_adjustments,
  public.gift_receipt_records,
  public.contribution_corrections,
  public.contribution_operation_audit_events,
  public.contribution_correction_requests,
  public.contribution_receipt_snapshots
TO service_role;

COMMIT;
