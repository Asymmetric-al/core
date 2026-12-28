-- AL-2278. Validate under SHARE UPDATE EXCLUSIVE so party writes can continue.
-- Recovery. A second run succeeds and changes nothing. This file has committed
-- if this returns true:
--   SELECT count(*) = 4 FROM pg_catalog.pg_constraint WHERE conrelid = 'public.parties'::regclass
--     AND convalidated AND conname IN ('parties_lifecycle_status_check', 'parties_merged_into_fk',
--       'parties_merged_into_kind_check', 'parties_merged_into_not_self_check');
-- Down: rollback_20270357472020_al2278_validate_party_rules.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.parties
  VALIDATE CONSTRAINT parties_lifecycle_status_check,
  VALIDATE CONSTRAINT parties_merged_into_not_self_check,
  VALIDATE CONSTRAINT parties_merged_into_kind_check,
  VALIDATE CONSTRAINT parties_merged_into_fk;

COMMIT;
