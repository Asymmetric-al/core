-- AL-578: validate the three constraints that
-- 20270357210000_al578_receipt_disclosures.sql added NOT VALID to
-- public.gift_receipt_facts.
--
-- In its own transaction: the scan takes ShareUpdateExclusiveLock, so receipts
-- are read and written meanwhile. Every present row passes, because it has the
-- column's default and no pin.
--
-- Recovery. A second run succeeds and changes nothing. This file has committed
-- when the read-only check below is true.
-- Check begins
--   SELECT COALESCE(pg_catalog.bool_and(convalidated), false) AS committed
--     FROM pg_catalog.pg_constraint
--    WHERE conrelid = 'public.gift_receipt_facts'::regclass
--      AND conname IN ('gift_receipt_facts_disclosure_check',
--                      'gift_receipt_facts_dating_pin_check',
--                      'gift_receipt_facts_dating_fact_fk');
-- Check ends
--
-- Down begins
--   -- PostgreSQL has no UNVALIDATE CONSTRAINT, and the rollback of
--   -- 20270357210000 keeps the columns and these constraints.
--   BEGIN;
--   SELECT 1;
--   COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.gift_receipt_facts
  VALIDATE CONSTRAINT gift_receipt_facts_disclosure_check;
ALTER TABLE public.gift_receipt_facts
  VALIDATE CONSTRAINT gift_receipt_facts_dating_pin_check;
ALTER TABLE public.gift_receipt_facts
  VALIDATE CONSTRAINT gift_receipt_facts_dating_fact_fk;

COMMIT;
