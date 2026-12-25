-- Rollback of 20270357369000_al3339_partner_note_key.sql.
-- Roll the application back first: the new one calls the seven-argument command.
-- Notes and their crm_command_logs rows stay. A draft that is sent again after
-- this rollback is stored a second time, as before.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.record_missionary_partner_activity(uuid, uuid, text, text, text, timestamptz, uuid);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.record_missionary_partner_activity(uuid, uuid, text, text, text, timestamptz, uuid);
RESET ROLE;

NOTIFY pgrst, 'reload schema';

COMMIT;
