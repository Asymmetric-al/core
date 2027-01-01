-- AL-2671. Validate references separately from adding the columns.
-- Recovery. A second run succeeds and changes nothing. Check both constraints first.
-- Check begins
-- SELECT count(*) = 2 AS committed FROM pg_catalog.pg_constraint
-- WHERE conrelid = pg_catalog.to_regclass('private.donor_logins') AND convalidated
-- AND conname IN ('donor_move_source_fk', 'donor_moved_from_fk');
-- Check ends
-- Version: 20270357366802.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE private.donor_logins VALIDATE CONSTRAINT donor_move_source_fk,
  VALIDATE CONSTRAINT donor_moved_from_fk;
COMMIT;
