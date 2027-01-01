-- Down for 20270357366829 (AL-1806). It refuses until the down file of 20270357366830 has run,
-- because that one asks which addresses are registered. It deletes that record. Mail to a forwarding
-- address then has no owner here, so end the forwarding at the mail service first. Every open setup goes
-- back to its saved draft. The older routes get back the answer they had before: no address is held.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF pg_catalog.to_regclass('private.support_address_mail') IS NOT NULL THEN
    RAISE EXCEPTION 'al1806: roll back 20270357366830 first' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION public.register_support_address_setup(uuid, uuid, uuid, integer, text);
DROP FUNCTION public.read_support_address_setup(uuid, uuid);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.register_support_address_setup(uuid, uuid, uuid, integer, text);
DROP FUNCTION tenant_guard.read_support_address_setup(uuid, uuid);
RESET ROLE;
DROP FUNCTION private.support_address_plan(private.support_address_setups, text);
DROP FUNCTION private.support_owns_address(uuid, text);
DROP FUNCTION private.support_address_generation(uuid, uuid);
DROP FUNCTION private.support_address_target(uuid, text);
DROP FUNCTION private.support_address_forwards(uuid, text, text);
DROP FUNCTION private.support_address_goes_to(uuid, text);
DROP FUNCTION private.support_address_proof(uuid, text, text, uuid, integer);
DROP FUNCTION private.support_receiving_domains(uuid);

CREATE OR REPLACE FUNCTION private.support_address_reserved(p_tenant_id uuid, p_address text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT false;
$$;

DROP FUNCTION private.support_reserved_addresses(uuid);

COMMENT ON FUNCTION private.support_address_reserved(uuid, text) IS
  'Whether a guided Support address setup holds this address for the organization (AL-1806). No setup exists before 20270357366828, so the answer is no. The old saved routes refuse an address that is held. The answer ignores letter case, because it only ever refuses: it never says who owns an address or where mail goes. EXECUTE for tenant_guard only.';

UPDATE private.support_address_setups
   SET receiving_address = NULL, connection_id = NULL, revision = revision + 1, generation = generation + 1
 WHERE receiving_address IS NOT NULL AND state = 'open';
DROP TABLE private.support_address_targets;

NOTIFY pgrst, 'reload schema';
COMMIT;
