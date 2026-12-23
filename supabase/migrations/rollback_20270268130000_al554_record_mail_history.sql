-- Down for 20270268130000_al554_record_mail_history.sql. New mail stops writing
-- history. The rows already written stay.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP TRIGGER record_mail_communication ON public.email_send_logs;
DROP FUNCTION private.record_mail_communication();
COMMIT;
