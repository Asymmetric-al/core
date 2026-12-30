-- Rollback of 20270357366715_al2141_private_check_in.sql. Operator use only; the
-- migration runner never applies it. Run it only after the missionary and staff
-- releases that call these functions are no longer serving. It refuses while a
-- check-in is stored, because dropping the table would delete what a person wrote.
-- Empty revisions and their receipts contain no writing. With callers retired,
-- dropping them cannot let a delayed request through the removed command.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.check_in_drafts IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.check_in_drafts WHERE body <> '') THEN
    RAISE EXCEPTION 'Down of 20270357366715 refused: a private check-in is stored'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION public.delete_expired_check_in_drafts();
DROP FUNCTION public.save_check_in_draft(UUID, TEXT, UUID, UUID);
DROP FUNCTION public.read_check_in_draft(UUID);
DROP FUNCTION public.check_ins_offered(UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.save_check_in_draft(UUID, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.read_check_in_draft(UUID);
DROP FUNCTION tenant_guard.check_ins_offered(UUID);
RESET ROLE;
DROP FUNCTION private.share_lock_check_in_draft_period();
DROP TABLE private.check_in_draft_operations;
DROP TABLE private.check_in_drafts;
DROP TABLE private.check_in_draft_period;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
