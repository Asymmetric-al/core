-- AL-2681: validate public.staged_gift_holds_reason_check in a separate
-- transaction so 20270161010000 releases its ACCESS EXCLUSIVE lock before
-- this scan runs under SHARE UPDATE EXCLUSIVE with no row rewrite.
--
-- Check begins
-- SELECT c.convalidated
--   FROM pg_catalog.pg_constraint AS c
--  WHERE c.conrelid = 'public.staged_gift_holds'::regclass
--    AND c.conname = 'staged_gift_holds_reason_check';
-- Check ends
--
-- Down: no-op (expand-safe). Keep the validated expanded
-- public.staged_gift_holds_reason_check constraint intact on rollback so
-- historical immutable 'donor_legal_name_missing' hold rows remain valid.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.staged_gift_holds
  VALIDATE CONSTRAINT staged_gift_holds_reason_check;

COMMIT;
