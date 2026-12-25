-- AL-3339 / ISM-29. Validates the three checks that 20270357364357 added NOT VALID with the
-- mail purpose auth_monthly_gift_proof. Every row the older checks allowed, these allow, so
-- validation finds none that fails. It reads each table under SHARE UPDATE EXCLUSIVE, which
-- holds back no reader and no writer, and waits at most five seconds for each lock.
--
-- Recovery. One transaction: a run that fails leaves nothing behind, and a second run after
-- a commit succeeds and changes nothing. The check is true only once this file has committed.
-- Check begins
-- SELECT pg_catalog.count(*) = 3 AS committed
--   FROM pg_catalog.pg_constraint AS c
--  WHERE c.convalidated
--    AND pg_catalog.strpos(pg_catalog.pg_get_constraintdef(c.oid), 'auth_monthly_gift_proof') > 0
--    AND (c.conrelid, c.conname) IN (
--      ('public.email_send_logs'::regclass, 'email_send_logs_purpose_check'),
--      ('public.email_send_logs'::regclass, 'email_send_logs_gateway_record_check'),
--      ('public.communication_events'::regclass, 'communication_events_reason_check'));
-- Check ends
-- Version: 20270357364358.
--
-- Down: none needed; rollback_20270357364357_al3339_monthly_gift_proof.sql keeps the checks.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.email_send_logs VALIDATE CONSTRAINT email_send_logs_purpose_check;
ALTER TABLE public.email_send_logs VALIDATE CONSTRAINT email_send_logs_gateway_record_check;
ALTER TABLE public.communication_events VALIDATE CONSTRAINT communication_events_reason_check;

COMMIT;
