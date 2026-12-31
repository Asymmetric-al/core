-- AL-1743. Validates the two checks that 20270357366781 added NOT VALID for Support replies.
-- Every row the older checks allowed, these allow, so validation finds none that fails. It reads
-- each table under SHARE UPDATE EXCLUSIVE, which holds back no reader and no writer, and waits at
-- most five seconds for each lock.
--
-- Recovery. One transaction: a run that fails leaves nothing behind, and a second run after
-- a commit succeeds and changes nothing. The check is true only once this file has committed.
-- Check begins
-- SELECT pg_catalog.count(*) = 2 AS committed
--   FROM pg_catalog.pg_constraint AS c
--  WHERE c.convalidated
--    AND ((c.conrelid = 'public.communication_events'::regclass
--          AND c.conname = 'communication_events_reason_check'
--          AND pg_catalog.strpos(pg_catalog.pg_get_constraintdef(c.oid), 'support_reply') > 0)
--      OR (c.conrelid = 'public.support_messages'::regclass
--          AND c.conname = 'support_messages_delivery_state_chk'
--          AND pg_catalog.strpos(pg_catalog.pg_get_constraintdef(c.oid), 'suppressed') > 0));
-- Check ends
-- Version: 20270357366782.
--
-- Down: none needed; rollback_20270357366781_al1743_support_reply.sql keeps the checks.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.communication_events VALIDATE CONSTRAINT communication_events_reason_check;
ALTER TABLE public.support_messages VALIDATE CONSTRAINT support_messages_delivery_state_chk;

COMMIT;
