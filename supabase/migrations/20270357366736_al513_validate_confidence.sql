-- AL-513. Validate after releasing the exclusive lock that replaced the check.
-- Recovery. A second run succeeds without a change. This check is true after commit.
-- Check begins
-- SELECT EXISTS (SELECT FROM pg_catalog.pg_constraint
--   WHERE conrelid = 'public.donor_merge_candidates'::regclass
--     AND conname = 'donor_merge_candidates_confidence_check' AND convalidated
--     AND pg_catalog.strpos(pg_catalog.pg_get_constraintdef(oid), 'high') > 0);
-- Check ends
-- Version: 20270357366736.
--
-- Down: rollback_20270357366735_al513_duplicate_scan.sql restores the earlier check.

BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.donor_merge_candidates VALIDATE CONSTRAINT donor_merge_candidates_confidence_check;
COMMIT;
