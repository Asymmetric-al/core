-- Down for 20270312030000_al556_delivery_facts.sql. The history stops moving.
-- The statuses, complaints and conflicts already recorded stay, with their
-- columns and the trigger that protects them. The forward file can run again.
-- Facts recorded while the triggers are absent stay in email_events and
-- email_send_logs. Applying the forward file again does not carry them to the
-- history, and a later contradiction then opens no case.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP TRIGGER settle_mail_communication ON public.email_send_logs;
DROP TRIGGER advance_mail_communication ON public.email_events;
DROP FUNCTION private.advance_mail_communication();
DROP FUNCTION private.communication_delivery_step(text, text);
COMMIT;
