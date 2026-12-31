-- AL-1835. Validates the three checks that 20270357366805 added NOT VALID for recorded requests.
-- Every row the older rules allowed, these allow, so validation finds none that fails. It reads
-- each table under SHARE UPDATE EXCLUSIVE, which holds back no reader and no writer, and waits at
-- most five seconds for each lock.
--
-- Recovery. One transaction: a run that fails leaves nothing behind, and a second run after
-- a commit succeeds and changes nothing. The check is true only once this file has committed.
-- Check begins
-- SELECT pg_catalog.count(*) = 3 AS committed
--   FROM pg_catalog.pg_constraint AS c
--  WHERE c.convalidated
--    AND ((c.conrelid = 'public.support_inboxes'::regclass
--          AND c.conname = 'support_inboxes_addresses_together_chk')
--      OR (c.conrelid = 'public.support_conversations'::regclass
--          AND c.conname = 'support_conversations_origin_chk')
--      OR (c.conrelid = 'public.support_conversations'::regclass
--          AND c.conname = 'support_conversations_channel_chk'
--          AND pg_catalog.strpos(pg_catalog.pg_get_constraintdef(c.oid), 'in_person') > 0));
-- Check ends
-- Version: 20270357366806.
--
-- Down: none needed; rollback_20270357366805_al1835_recorded_requests.sql takes the checks away.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.support_inboxes VALIDATE CONSTRAINT support_inboxes_addresses_together_chk;
ALTER TABLE public.support_conversations VALIDATE CONSTRAINT support_conversations_channel_chk;
ALTER TABLE public.support_conversations VALIDATE CONSTRAINT support_conversations_origin_chk;

COMMIT;
