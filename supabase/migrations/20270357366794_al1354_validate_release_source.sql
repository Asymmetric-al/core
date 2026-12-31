-- Recovery. A second run succeeds unchanged. Confirm convalidated for
-- site_releases_move_source_fk before repairing a missing ledger row.
-- Check begins
-- SELECT convalidated FROM pg_constraint WHERE conname='site_releases_move_source_fk';
-- Check ends
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.site_releases VALIDATE CONSTRAINT site_releases_move_source_fk;
COMMIT;
