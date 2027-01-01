-- Down for 20270357366820_al1806_legacy_route_safety.sql (AL-1806). Run it as the migrating role, after every
-- application with the job support_route_resume is rolled back, and after the down files of 20270357366828 and
-- 20270357366822. The down file of 20270357366577 comes after this one and refuses until then.
--
-- It refuses (55000) while a part of the guided setup is installed: 20270357366829 defines
-- private.support_address_reserved, and 20270357366828 reads private.support_route_matches, which goes here. It
-- also refuses while 20270357366822 is installed, which needs the saved routes to be safe. It then takes its own
-- lines out of the three commands and drops the rest.
-- What other migrations wrote in those commands stays, so their down files can run before or after this one.
--
-- With the old commands, a save again moves a route that another inbox has. No route, review or email is lost. A
-- job that still waits ends as unknown and its emails stay in review. A request that a route queued keeps its key
-- and is still processed.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on public.support_inbound_routes.
-- Nothing is scanned. Each wait ends after five seconds (55P03) and changes nothing: run the file again.
--
-- 20270357366820 can run again after this file.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $check$
BEGIN
  IF (SELECT pg_catalog.btrim(p.prosrc, E' \n') FROM pg_catalog.pg_proc AS p
       WHERE p.oid = 'private.support_address_reserved(uuid, text)'::pg_catalog.regprocedure)
     IS DISTINCT FROM 'SELECT false;'
     OR pg_catalog.to_regclass('private.support_address_setups') IS NOT NULL THEN
    RAISE EXCEPTION 'support_address_setup_still_installed' USING ERRCODE = '55000';
  END IF;
  IF pg_catalog.to_regclass('private.tenant_resend_receiving') IS NOT NULL THEN
    RAISE EXCEPTION 'al1806: roll back 20270357366822 first' USING ERRCODE = '55000';
  END IF;
END;
$check$;

DROP TRIGGER support_route_address_is_free ON public.support_inbound_routes;
DROP FUNCTION private.support_route_address_is_free();
DROP FUNCTION public.support_resume_route_reviews(uuid, uuid, bigint, integer);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.support_resume_route_reviews(uuid, uuid, bigint, integer);

DO $edits$
DECLARE
  v_edit record;
  v_definition text;
BEGIN
  FOR v_edit IN
    SELECT * FROM (
      VALUES
        ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::pg_catalog.regprocedure,
         $added$
  -- Nothing after this RETURN runs. The text stays for the migrations that change it.
  RETURN tenant_guard.save_route_for_mail(
    v_ctx, p_inbound_email_id, p_inbox_id, p_scope, p_match_value, p_domain_default_confirmed
  );
$added$),
        ('tenant_guard.support_update_inbound_route(uuid,uuid,text,boolean)'::pg_catalog.regprocedure,
         $added$
  PERFORM private.check_support_route_change(v_ctx.tenant_id, p_route_id, p_inbox_id, p_is_active);
$added$),
        ('tenant_guard.inbound_email_ensure_routing_review(uuid,uuid,text,text[])'::pg_catalog.regprocedure,
         $added$
  -- The worker read the routes before the lock above.
  IF tenant_guard.continue_by_saved_route(p_tenant_id, p_inbound_email_id) THEN
    v_created := FALSE;
  END IF;
$added$)
    ) AS e (command, added)
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(v_edit.command);

    IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_edit.added)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_edit.command;
    END IF;

    EXECUTE pg_catalog.replace(v_definition, v_edit.added, '');
  END LOOP;
END;
$edits$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION tenant_guard.save_route_for_mail(
  tenant_guard.command_context, uuid, text, text, text, boolean
);
DROP FUNCTION tenant_guard.continue_by_saved_route(uuid, uuid);
DROP FUNCTION tenant_guard.continue_route_mail(uuid, uuid, uuid, integer, timestamptz, uuid);
DROP FUNCTION private.check_support_route_change(uuid, uuid, text, boolean);
DROP FUNCTION private.lock_support_settings(uuid, boolean);
DROP FUNCTION private.support_route_holders(uuid, text, text);
DROP FUNCTION private.support_route_settles(public.support_inbound_routes, text[]);
DROP FUNCTION private.support_route_matches(uuid, text[]);
DROP FUNCTION private.support_named_addresses(text[]);
DROP FUNCTION private.support_address_reserved(uuid, text);

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
