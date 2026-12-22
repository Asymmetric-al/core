-- EXPAND-EXCEPTION: revokes DELETE and TRUNCATE on six tables of permanent money records from service_role; no build, job, script or function of the running release deletes or truncates them as that role issue=AL-3569
-- AL-3569: the server role cannot delete permanent money records.
--
-- Six tables keep what happened to a gift after it was given: its corrections,
-- the adjustments its effective value is worked out from, the requests that
-- were approved, the receipts issued, the receipt snapshots and the operation
-- audit. Each was granted ALL to service_role when it was created.
-- 20261126190000 already took TRUNCATE, REFERENCES, TRIGGER and MAINTAIN from
-- service_role on every relation in public; DELETE stayed. This file takes
-- DELETE, and names TRUNCATE too so that these tables do not depend on that
-- sweep. service_role keeps SELECT, INSERT and UPDATE, as on
-- public.contribution_refund_attempts (20260710170000).
--
-- This narrows decision D-111 (service_role keeps the platform's default
-- privileges until WP4's exit) for DELETE on these six tables only. Every other
-- table, public.donations included, stays as D-111 ruled.
--
-- Unchanged: the tables' owner, the cascade from public.donations, which runs
-- as the owner of the table it deletes from and not as the caller, and every
-- other role. No row is read or written.
--
-- Recovery. A second run does not fail and changes nothing more. This file has
-- committed when this read-only check is true:
--   SELECT NOT EXISTS (
--     SELECT 1
--       FROM unnest(ARRAY['contribution_adjustments', 'gift_receipt_records',
--              'contribution_corrections', 'contribution_operation_audit_events',
--              'contribution_correction_requests',
--              'contribution_receipt_snapshots']) AS name
--      WHERE has_table_privilege('service_role', 'public.' || name, 'DELETE')
--   ) AS committed;
--
-- Down: rollback_20270268112000_al3569_permanent_money_records.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

REVOKE DELETE, TRUNCATE ON TABLE
  public.contribution_adjustments,
  public.gift_receipt_records,
  public.contribution_corrections,
  public.contribution_operation_audit_events,
  public.contribution_correction_requests,
  public.contribution_receipt_snapshots
FROM service_role;

COMMIT;
