-- AL-2678 (WP5 rest, part C; issue 2835's comment of 28 November, item
-- 10). tenant_guard.confirm_worker_security_level raises P0002 itself when
-- the Party is not in the organization, under its own locks, instead of
-- handing that case to restrict_worker_publication.
--
-- 1. tenant_guard.confirm_worker_security_level: its text from
--    20261127090000 with the Party's NOT FOUND refused here (P0002, "No
--    Party with that id in this organization", restrict's own words) before
--    the level comparison. A found Party is compared and confirmed exactly
--    as before; the answers, signature, owner and grants are unchanged.
--
-- Locks at migration time: an object lock on the function; no table lock.
--
-- What the running build does: its confirm is answered as before; a Party
-- that is not in the organization is still P0002.
--
-- Recovery. The statement is CREATE OR REPLACE and runs again unchanged.
-- This file has committed when this read-only check returns true (false
-- before it, never an error):
-- Check begins
--   SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef('tenant_guard.confirm_worker_security_level(uuid,uuid,text,text,text)'::pg_catalog.regprocedure), 'IF NOT FOUND THEN') > 0 AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261127120200.
--
-- Down (one transaction): the command's text and comment from
-- 20261127090000, replaced as its owner.
-- Down begins
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
--   SET LOCAL ROLE tenant_guard;
--   CREATE OR REPLACE FUNCTION tenant_guard.confirm_worker_security_level(
--   \lines 63-124 of 20261127090000_wp5_rest2b_confirm_level.sql
--   RESET ROLE;
--   REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Replaced as its owner, which holds CREATE on its schema only for this.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.confirm_worker_security_level(
  p_tenant_id UUID,
  p_party_id UUID,
  p_expected_level TEXT,
  p_expected_source TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_level TEXT;
  v_source TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);
  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;
  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR ('safety.restrict_publication' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  SELECT p.security_level, p.security_level_source
    INTO v_level, v_source
    FROM public.parties AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.id = p_party_id
     FOR UPDATE;
  -- Issue 2835 item 10: a Party that is not in the organization is this
  -- command's own refusal, under its locks, not restrict's.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No Party with that id in this organization' USING ERRCODE = 'P0002';
  END IF;
  IF v_level IS DISTINCT FROM p_expected_level
     OR v_source IS DISTINCT FROM p_expected_source THEN
    RAISE EXCEPTION 'The level changed since it was read' USING ERRCODE = '22023';
  END IF;

  RETURN tenant_guard.restrict_worker_publication(
    v_ctx.tenant_id, p_party_id, p_expected_level, NULL, NULL, p_reason
  );
END;
$$;
COMMENT ON FUNCTION tenant_guard.confirm_worker_security_level(UUID, UUID, TEXT, TEXT, TEXT) IS
  'Human command (AL-2678, WP5 rest part B; issue 2835): confirms a worker''s security level only while the Party still holds the level and source the staff member read, checked under restrict_worker_publication''s locks after its authority re-check (42501); otherwise 22023 and nothing written; a Party not in the organization is P0002, raised here. Needs safety.restrict_publication.';
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
