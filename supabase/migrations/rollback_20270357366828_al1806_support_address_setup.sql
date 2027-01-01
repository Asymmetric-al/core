-- Down for 20270357366828 (AL-1806). It refuses until the down file of 20270357366829 has run. It deletes
-- every unfinished setup and the record of who asked for what. An inbox keeps its address: this file never
-- wrote one.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF pg_catalog.to_regclass('private.support_address_targets') IS NOT NULL THEN
    RAISE EXCEPTION 'al1806: roll back 20270357366829 first' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION public.cancel_support_address_setup(uuid, uuid, uuid, integer);
DROP FUNCTION public.save_support_address_setup(uuid, uuid, uuid, integer, text, text, text, text, text);
DROP FUNCTION public.read_support_address_setups(uuid);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.cancel_support_address_setup(uuid, uuid, uuid, integer);
DROP FUNCTION tenant_guard.save_support_address_setup(uuid, uuid, uuid, integer, text, text, text, text, text);
DROP FUNCTION tenant_guard.read_support_address_setups(uuid);
RESET ROLE;
DROP FUNCTION private.support_address_setup_list(uuid, uuid);
DROP FUNCTION private.support_address_conflict(uuid, uuid, text, text);
DROP FUNCTION private.support_address_signs_in(uuid, text);
DROP FUNCTION private.support_address_asked(uuid, uuid, jsonb);
DROP FUNCTION private.hold_support_settings(tenant_guard.command_context);
DROP TABLE private.support_address_requests;
DROP TABLE private.support_address_setups;
DROP FUNCTION private.support_address_is_canonical(text);

NOTIFY pgrst, 'reload schema';
COMMIT;
