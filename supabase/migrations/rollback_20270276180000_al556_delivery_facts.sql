-- Down for 20270276180000_al556_delivery_facts.sql. The history stops moving.
-- The statuses, complaints and conflicts already recorded stay, with their
-- columns and the trigger that protects them. The forward file can run again.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP TRIGGER settle_mail_communication ON public.email_send_logs;
DROP TRIGGER advance_mail_communication ON public.email_events;
DROP FUNCTION private.advance_mail_communication();
DROP FUNCTION private.communication_delivery_step(text, text);
COMMIT;
