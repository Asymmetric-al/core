-- AL-1081. Validate the optional balance revision added by 20270357366696
-- after its exclusive locks have been released. The scan permits reads and
-- writes. Earlier members have no balance revision, and the foreign key has
-- checked every new member since the column was added.
--
-- Recovery. One transaction. A second run after commit succeeds and changes
-- nothing. This check is true when the validation has committed.
-- Check begins
-- SELECT EXISTS (
--   SELECT 1 FROM pg_catalog.pg_constraint
--    WHERE conrelid = 'private.settlement_snapshot_members'::regclass
--      AND conname = 'settlement_snapshot_members_balance_fk'
--      AND convalidated) AS committed;
-- Check ends
-- Version: 20270357366697.
-- Down: rollback_20270357366696_al1081_independent_payout_debit.sql removes
-- the foreign key with its column if there is no evidence to protect.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE private.settlement_snapshot_members
  VALIDATE CONSTRAINT settlement_snapshot_members_balance_fk;

COMMIT;
