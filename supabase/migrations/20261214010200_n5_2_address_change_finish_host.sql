-- N5 part 2, PR 1b (AL-2671): a change of address is finished only on the
-- name its links were issued for.
--
-- 20261212010100 made every link and landing guard refuse a link whose
-- stored host is no longer the Core name its surface is mapped to.
-- tenant_guard.finish_address_change was not among them, so a change
-- recorded before the staff or donor surface moved to another name could
-- still be applied after the move. It is re-created with that one condition
-- added to its refusal; its owner, signature and grants are unchanged.
--
-- The way back (no rollback file ships; run by hand before real data):
-- restore tenant_guard.finish_address_change from 20261130030000 with
-- CREATE OR REPLACE, as tenant_guard, under GRANT CREATE ON SCHEMA
-- tenant_guard TO tenant_guard and SET LOCAL ROLE tenant_guard, then
-- RESET ROLE and REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard.
-- Its EXECUTE grant to service_role alone stays.
BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.finish_address_change(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_kind TEXT,
  p_recipient_user_id UUID,
  p_request_id UUID,
  p_applied BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
  v_now TIMESTAMPTZ;
  v_outcome TEXT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector
   FOR UPDATE;
  IF v_link.id IS NOT NULL AND v_link.recipient_user_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('asym-login-link-epoch:' || v_link.recipient_user_id::TEXT, 0));
  END IF;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR p_landing_digest IS NULL
     OR NOT private.digests_equal(v_link.landing_digest, p_landing_digest)
     OR v_link.surface IS DISTINCT FROM p_surface
     OR v_link.kind IS DISTINCT FROM p_kind
     OR v_link.kind NOT IN ('address_change_current', 'address_change_new')
     OR v_link.status <> 'landed'
     OR v_link.recipient_user_id IS DISTINCT FROM p_recipient_user_id
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS DISTINCT FROM v_link.host THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  v_outcome := private.finish_address_change_request(
    v_link.id, p_request_id, v_link.recipient_user_id, p_applied, v_now);
  IF v_outcome = 'applied' THEN
    PERFORM private.advance_login_link_epoch(v_link.recipient_user_id);
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'status', CASE v_outcome WHEN 'already' THEN 'applied' ELSE v_outcome END);
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
