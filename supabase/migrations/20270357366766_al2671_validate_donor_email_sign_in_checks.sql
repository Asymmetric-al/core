-- AL-2671. Validates the three checks that 20270357366765 added NOT VALID with the donor's
-- sign-in by mail. Every row the older checks allowed, these allow, so validation finds
-- none that fails. It reads each table under SHARE UPDATE EXCLUSIVE, which holds back no
-- reader and no writer, and waits at most five seconds for each lock.
--
-- Recovery. One transaction: a run that fails leaves nothing behind, and a second run after
-- a commit succeeds and changes nothing. The check is true only once this file has committed.
-- Check begins
-- SELECT pg_catalog.count(*) = 3 AS committed
--   FROM pg_catalog.pg_constraint AS c
--  WHERE c.convalidated
--    AND pg_catalog.strpos(pg_catalog.pg_get_constraintdef(c.oid), 'sign_in') > 0
--    AND (c.conrelid, c.conname) IN (
--      ('public.protected_action_links'::regclass, 'protected_action_links_code_check'),
--      ('public.email_send_logs'::regclass, 'email_send_logs_purpose_check'),
--      ('public.email_send_logs'::regclass, 'email_send_logs_gateway_record_check'));
-- Check ends
-- Version: 20270357366766.
--
-- Down: none needed; rollback_20270357366765_al2671_donor_email_sign_in.sql drops the first
-- check and keeps the two on public.email_send_logs.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.protected_action_links VALIDATE CONSTRAINT protected_action_links_code_check;
ALTER TABLE public.email_send_logs VALIDATE CONSTRAINT email_send_logs_purpose_check;
ALTER TABLE public.email_send_logs VALIDATE CONSTRAINT email_send_logs_gateway_record_check;

COMMIT;
