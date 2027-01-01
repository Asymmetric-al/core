-- AL-1806. Validates the two checks that 20270357366825 added NOT VALID with the purposes of the mail
-- that checks a reply destination. Every row the older checks allowed, these allow, so validation
-- finds none that fails. It reads the table under SHARE UPDATE EXCLUSIVE, which holds back no reader
-- and no writer, and waits at most five seconds for the lock.
--
-- Recovery. One transaction: a run that fails leaves nothing behind, and a second run after
-- a commit succeeds and changes nothing. The check is true only once this file has committed.
-- Check begins
-- SELECT pg_catalog.count(*) = 2 AS committed
--   FROM pg_catalog.pg_constraint AS c
--  WHERE c.convalidated
--    AND pg_catalog.strpos(pg_catalog.pg_get_constraintdef(c.oid), 'reply_mailbox_check') > 0
--    AND c.conrelid = 'public.email_send_logs'::regclass
--    AND c.conname IN ('email_send_logs_purpose_check', 'email_send_logs_gateway_record_check');
-- Check ends
-- Version: 20270357366826.
--
-- Down: none needed; rollback_20270357366825_al1806_reply_mailboxes.sql puts both checks back.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.email_send_logs VALIDATE CONSTRAINT email_send_logs_purpose_check;
ALTER TABLE public.email_send_logs VALIDATE CONSTRAINT email_send_logs_gateway_record_check;

COMMIT;
