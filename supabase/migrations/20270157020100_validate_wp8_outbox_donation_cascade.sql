-- AL-2681. Validate the three replacements after 20270157020000 commits.
-- SHARE UPDATE EXCLUSIVE on the outbox and ROW SHARE on donations allow
-- normal reads and writes during the scans. Bound the combined statement.
-- If validation fails, the swap remains in force. Resolve contention or
-- investigate drift before retrying this file. Never discard history.
--
-- Check begins
-- SELECT count(*) = 3 AND bool_and(confdeltype = 'c' AND convalidated) AS validated
-- FROM pg_catalog.pg_constraint
-- WHERE conrelid = 'public.donation_saga_outbox'::regclass
--   AND confrelid = 'public.donations'::regclass AND contype = 'f'
--   AND conname IN ('donation_saga_outbox_donation_same_tenant_fk',
--                   'donation_saga_outbox_account_fk',
--                   'donation_saga_outbox_intake_amount_fk');
-- Check ends
-- A second validation is a no-op. Repair a missing ledger entry only on
-- confirmed commit per docs/ops/release-job.md. Down as in 20270157020000.

BEGIN;
SET LOCAL lock_timeout = '500ms';
SET LOCAL statement_timeout = '5min';

ALTER TABLE public.donation_saga_outbox
  VALIDATE CONSTRAINT donation_saga_outbox_donation_same_tenant_fk,
  VALIDATE CONSTRAINT donation_saga_outbox_account_fk,
  VALIDATE CONSTRAINT donation_saga_outbox_intake_amount_fk;

COMMIT;
