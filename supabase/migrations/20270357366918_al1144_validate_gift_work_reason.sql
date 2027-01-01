-- AL-1144. Validate the reasons of a waiting gift that 20270357366917 changed,
-- once its exclusive lock has been released. The scan permits reads and writes.
-- Every row already meets the check: the older one allowed fewer reasons.
--
-- Recovery. One transaction. A second run after commit succeeds and changes
-- nothing. This check is true when the validation has committed.
-- Check begins
-- SELECT EXISTS (
--   SELECT 1 FROM pg_catalog.pg_constraint
--    WHERE conrelid = 'private.field_account_gift_work'::regclass
--      AND conname = 'field_account_gift_work_reason_check'
--      AND convalidated) AS committed;
-- Check ends
-- Version: 20270357366918.
-- Down: rollback_20270357366917_al1144_gifts_at_the_start.sql puts back the older check.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE private.field_account_gift_work
  VALIDATE CONSTRAINT field_account_gift_work_reason_check;

COMMIT;
