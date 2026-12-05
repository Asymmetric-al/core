-- N5 part 2, PR 1c (AL-2671): a landing is used only on its mapped name.
--
-- 20261212010100 made a link and its landing live only while the link's
-- stored host is the Core name its surface is mapped to now, in the eight
-- guards of its item 7. tenant_guard.consume_protected_landing was not among
-- them: it refused a landing only when its surface had no mapped name at
-- all, so a landing opened before its surface's name moved was still used
-- while the name was moved. It now refuses unless the mapped name is the
-- landing's stored host, as the other guards do, and a landing opened
-- before a move is used once the name is restored. The function keeps its
-- owner (tenant_guard), signature and grants; only that condition changes,
-- and the build stops if it is not found exactly once.
--
-- The way back (no rollback file ships; run by hand before real data):
--   In tenant_guard.consume_protected_landing, put back
--   "private.protected_link_host(p_tenant_id, v_link.name_generation,
--   v_link.surface) IS NULL" in place of the same call followed by
--   "IS DISTINCT FROM v_link.host", with CREATE OR REPLACE from
--   pg_get_functiondef as tenant_guard (on a hosted database, under GRANT
--   CREATE ON SCHEMA tenant_guard TO tenant_guard and SET LOCAL ROLE
--   tenant_guard, then RESET ROLE and REVOKE CREATE ON SCHEMA tenant_guard
--   FROM tenant_guard). Its EXECUTE grant to service_role alone stays.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $mapped_landing$
DECLARE
  v_old constant text :=
    'private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NULL';
  v_new constant text :=
    'private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS DISTINCT FROM v_link.host';
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc p
   WHERE p.oid = 'tenant_guard.consume_protected_landing(uuid,text,text,bytea,bigint,text,uuid)'::regprocedure
     AND p.prosecdef
     AND p.proowner = 'tenant_guard'::regrole
     AND pg_catalog.pg_get_userbyid(p.proowner) = current_user;
  IF pg_catalog.array_length(pg_catalog.string_to_array(v_definition, v_old), 1) IS DISTINCT FROM 2
     OR pg_catalog.strpos(v_definition, v_new) <> 0 THEN
    RAISE EXCEPTION 'consume_protected_landing: the mapped-name condition is not found exactly once';
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END $mapped_landing$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
