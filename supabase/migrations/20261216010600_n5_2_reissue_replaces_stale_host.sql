-- N5 part 2, PR 1c (AL-2671): a re-issue replaces a new-address link made
-- stale by a move of its name.
--
-- 20261212010100 made a link and its landing live only while the link's
-- stored host is the Core name its surface is mapped to now, in the eight
-- guards of its item 7, and 20261216010500 added the landing's use.
-- tenant_guard.issue_address_change (20261130030000) still replaced another
-- login's live address_change_new link for the same new address only when
-- the link's surface had no mapped name at all, so a link left on a name
-- its surface no longer maps to, which no guard answers, still held the
-- address until it expired: the new request's second link was not
-- delivered. It now replaces such a link unless the mapped name is the
-- link's stored host, as the other guards do. The function keeps its owner
-- (tenant_guard), signature and grants; only that condition changes, in an
-- inline block run as tenant_guard, and the file stops if the condition is
-- not found exactly once in the definition it replaces.
--
-- The way back (no rollback file ships; run by hand before real data):
--   In tenant_guard.issue_address_change, put back
--   "private.protected_link_host(p_tenant_id, l.name_generation, l.surface)
--   IS NULL" in place of the same call followed by "IS DISTINCT FROM
--   l.host", with CREATE OR REPLACE from pg_get_functiondef as tenant_guard
--   (on a hosted database, under GRANT CREATE ON SCHEMA tenant_guard TO
--   tenant_guard and SET LOCAL ROLE tenant_guard, then RESET ROLE and
--   REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard). Its EXECUTE
--   grant to service_role alone stays.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $reissue_stale_host$
DECLARE
  v_old constant text :=
    'private.protected_link_host(p_tenant_id, l.name_generation, l.surface) IS NULL';
  v_new constant text :=
    'private.protected_link_host(p_tenant_id, l.name_generation, l.surface) IS DISTINCT FROM l.host';
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc p
   WHERE p.oid = 'tenant_guard.issue_address_change(uuid,bigint,text,uuid,text,text,text,bytea,bytea,text,bytea,bytea,integer,boolean,bigint)'::regprocedure
     AND p.prosecdef
     AND p.proowner = 'tenant_guard'::regrole
     AND pg_catalog.pg_get_userbyid(p.proowner) = current_user;
  IF pg_catalog.array_length(pg_catalog.string_to_array(v_definition, v_old), 1) IS DISTINCT FROM 2
     OR pg_catalog.strpos(v_definition, v_new) <> 0 THEN
    RAISE EXCEPTION 'issue_address_change: the stale-link host condition is not found exactly once';
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END $reissue_stale_host$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
