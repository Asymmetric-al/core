-- AL-2678 / AL-2671: validate donors_assignment_fkey added NOT VALID in
-- 20270176010000_wp5_worker_keys_expand.sql.
--
-- Runs in its own transaction under ShareUpdateExclusiveLock on public.donors
-- so concurrent reads and writes continue while keyed donor rows are verified
-- against public.missionaries (tenant_id, id).
--
-- Check begins
--   SELECT COALESCE(
--     (
--       SELECT convalidated
--         FROM pg_catalog.pg_constraint
--        WHERE conrelid = 'public.donors'::regclass
--          AND conname = 'donors_assignment_fkey'
--     ),
--     false
--   ) AS committed;
-- Check ends
--
-- Down begins
--   -- PostgreSQL has no UNVALIDATE CONSTRAINT; rolling back 20270176020000 is
--   -- a safe no-op before rolling back 20270176010000 (which drops
--   -- donors_assignment_fkey).
--   BEGIN;
--   SELECT 1;
--   COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.donors
  VALIDATE CONSTRAINT donors_assignment_fkey;

COMMIT;
