-- AL-2910 carry (lane A2b, item 12): an Eve command holds its operator's
-- administrator row from its opening to its end (ADR-0241:23-24).
--
-- 20270145010000's tenant_guard.begin_eve_operator_command checked the
-- administrator flag on the row tenant_guard.begin_human_command read, with
-- no lock. A demotion that committed between that read and the command's
-- write did not stop the write. The opening now re-reads the selected
-- assignment FOR SHARE, after begin_human_command has entered the
-- organization, and refuses (42501) unless the row is still the caller's
-- live staff row carrying the administrator flag. FOR SHARE conflicts with
-- every UPDATE of the row, so a demotion waits for the command's transaction
-- to end; a demotion already in flight makes the opening wait for it and
-- then read the row it committed, as tenant_guard.lock_live_assignment does
-- for the ministry lane. The guard role already holds SELECT and UPDATE on
-- authz.memberships and its tenant_guard_isolation policy admits the
-- organization it entered, so no grant changes.
--
-- Expand-only. It replaces one function whole, with every mark restated from
-- the catalog of a fresh replay (postgres-owned, plpgsql, VOLATILE, PARALLEL
-- UNSAFE, SECURITY INVOKER, search_path ''); CREATE OR REPLACE keeps its
-- owner and its grant (EXECUTE to tenant_guard only).
--
-- Check begins
-- SELECT
--   (SELECT strpos(p.prosrc, 'FOR SHARE') > 0
--      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--     WHERE n.nspname = 'tenant_guard'
--       AND p.proname = 'begin_eve_operator_command') AS locks_assignment,
--   (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--     WHERE n.nspname = 'tenant_guard'
--       AND strpos(p.prosrc, 'begin_eve_operator_command(p_tenant_id)') > 0
--       AND p.proname <> 'begin_eve_operator_command') AS eve_operator_commands;
-- -- Expected: true, 34.
-- Check ends
--
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- CREATE OR REPLACE FUNCTION tenant_guard.begin_eve_operator_command(p_tenant_id uuid)
--  RETURNS tenant_guard.command_context
--  LANGUAGE plpgsql
--  VOLATILE
--  PARALLEL UNSAFE
--  SECURITY INVOKER
--  SET search_path TO ''
-- AS $function$
-- DECLARE
--   v_ctx tenant_guard.command_context;
-- BEGIN
--   v_ctx := tenant_guard.begin_human_command(p_tenant_id);
--   IF tenant_guard.caller_id() IS NULL THEN
--     RAISE EXCEPTION 'platform: a platform command needs a signed-in caller'
--       USING ERRCODE = '42501';
--   END IF;
--   IF NOT COALESCE(private.is_platform_operator(tenant_guard.caller_id()), false) THEN
--     RAISE EXCEPTION 'platform: the caller is not a platform operator'
--       USING ERRCODE = '42501';
--   END IF;
--   IF COALESCE(tenant_guard.request_claims() ->> 'aal', '') <> 'aal2' THEN
--     RAISE EXCEPTION 'platform: a platform command needs a session verified with a second factor'
--       USING ERRCODE = '42501';
--   END IF;
--   IF v_ctx.role IS DISTINCT FROM 'staff' OR NOT COALESCE(v_ctx.is_tenant_admin, false) THEN
--     RAISE EXCEPTION 'eve: an Eve command needs the operator''s administrator row in this organization'
--       USING ERRCODE = '42501';
--   END IF;
--   RETURN v_ctx;
-- END;
-- $function$;
-- COMMIT;
-- Down ends

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION tenant_guard.begin_eve_operator_command(p_tenant_id uuid)
 RETURNS tenant_guard.command_context
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id);
  IF tenant_guard.caller_id() IS NULL THEN
    RAISE EXCEPTION 'platform: a platform command needs a signed-in caller'
      USING ERRCODE = '42501';
  END IF;
  IF NOT COALESCE(private.is_platform_operator(tenant_guard.caller_id()), false) THEN
    RAISE EXCEPTION 'platform: the caller is not a platform operator'
      USING ERRCODE = '42501';
  END IF;
  IF COALESCE(tenant_guard.request_claims() ->> 'aal', '') <> 'aal2' THEN
    RAISE EXCEPTION 'platform: a platform command needs a session verified with a second factor'
      USING ERRCODE = '42501';
  END IF;
  SELECT member.user_id, member.role::TEXT AS role, member.is_tenant_admin,
         member.is_active, member.revoked_at
    INTO v_assignment
    FROM authz.memberships AS member
   WHERE member.tenant_id = v_ctx.tenant_id
     AND member.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;
  IF (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.role = 'staff'
       AND v_assignment.is_tenant_admin
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE THEN
    RAISE EXCEPTION 'eve: an Eve command needs the operator''s administrator row in this organization'
      USING ERRCODE = '42501';
  END IF;
  RETURN v_ctx;
END;
$function$;

COMMIT;
