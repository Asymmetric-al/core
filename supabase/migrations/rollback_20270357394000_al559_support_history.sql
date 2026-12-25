-- Down for the AL-559 support history. New support messages stop writing
-- history. The lines already written stay.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP TRIGGER record_support_communication ON public.support_messages;
DROP FUNCTION private.record_support_communication();
COMMIT;
