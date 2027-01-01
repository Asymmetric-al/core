-- Rollback of 20270357366845_al2687_worker_clearance.sql. It refuses while a role was
-- switched, a grant exists or an opening is on record: the function it brings
-- back admits everybody with safety.restrict_publication, so it would give
-- access back to administrators who lost it, and it would drop a record that
-- nothing else holds.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE authz.security_clearance_roles, authz.identity_access_grants, private.sensitive_read_audit
  IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM authz.security_clearance_roles)
     OR EXISTS (SELECT 1 FROM authz.identity_access_grants)
     OR EXISTS (SELECT 1 FROM private.sensitive_read_audit) THEN
    RAISE EXCEPTION 'Clearance, access or sensitive reads are on record: this migration cannot be rolled back'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

DO $check$
BEGIN
  IF (SELECT pg_catalog.md5(p.prosrc)
        FROM pg_catalog.pg_proc AS p
       WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.reveal_worker_identity(uuid,uuid,text)')) IS DISTINCT FROM '268180a54c6d1cbf649cc949507e398f' THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.reveal_worker_identity(uuid,uuid,text)';
  END IF;
END
$check$;

DROP FUNCTION public.read_sensitive_reads(TEXT, TIMESTAMPTZ, UUID, UUID);
DROP FUNCTION public.read_identity_access(UUID);
DROP FUNCTION public.review_identity_emergency(UUID, TEXT);
DROP FUNCTION public.end_identity_access(UUID);
DROP FUNCTION public.start_identity_emergency(UUID, UUID, TEXT);
DROP FUNCTION public.decide_identity_access(UUID, BOOLEAN, INTEGER, BOOLEAN);
DROP FUNCTION public.request_identity_access(UUID, UUID, TEXT, INTEGER);
DROP FUNCTION public.read_security_clearance();
DROP FUNCTION public.set_security_clearance_role(TEXT, BOOLEAN, TEXT);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.reveal_worker_identity(p_tenant_id uuid, p_party_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_request_tenant_id UUID;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_reason TEXT;
  v_party_id UUID;
  v_identity RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');

  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;
  IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM v_ctx.tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
      USING ERRCODE = '42501';
  END IF;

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

  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;

  SELECT p.id
    INTO v_party_id
    FROM public.parties AS p
   WHERE p.id = p_party_id
     AND p.tenant_id = v_ctx.tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No Party with that id in this organization' USING ERRCODE = 'P0002';
  END IF;

  SELECT r.legal_name, r.real_country, r.precise_location
    INTO v_identity
    FROM private.party_restricted AS r
   WHERE r.party_id = v_party_id
     AND r.tenant_id = v_ctx.tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No private identity for that worker' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'worker_identity_revealed',
    'party',
    v_party_id::TEXT,
    pg_catalog.jsonb_build_object('reason', v_reason, 'assignment_id', v_ctx.assignment_id)
  );

  RETURN pg_catalog.jsonb_build_object(
    'party_id', v_party_id,
    'legal_name', v_identity.legal_name,
    'real_country', v_identity.real_country,
    'precise_location', v_identity.precise_location
  );
END;
$function$;
COMMENT ON FUNCTION tenant_guard.reveal_worker_identity(UUID, UUID, TEXT) IS
  'Human command (plan 5.4 and line 1006, AL-2678 r2b1): returns a worker''s legal name, country and location and writes one worker_identity_revealed audit row holding the reason, never the values. Needs safety.restrict_publication and a reason.';

DROP FUNCTION tenant_guard.read_sensitive_reads(UUID, TEXT, TIMESTAMPTZ, UUID, UUID);
DROP FUNCTION tenant_guard.read_identity_access(UUID, UUID);
DROP FUNCTION tenant_guard.review_identity_emergency(UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.end_identity_access(UUID, UUID);
DROP FUNCTION tenant_guard.start_identity_emergency(UUID, UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.decide_identity_access(UUID, UUID, BOOLEAN, INTEGER, BOOLEAN);
DROP FUNCTION tenant_guard.request_identity_access(UUID, UUID, UUID, TEXT, INTEGER);
DROP FUNCTION tenant_guard.read_security_clearance(UUID);
DROP FUNCTION tenant_guard.set_security_clearance_role(UUID, TEXT, BOOLEAN, TEXT);

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP TRIGGER end_erased_identity_access ON private.erased_parties;
DROP TRIGGER refuse_erased_identity_access ON authz.identity_access_grants;
DROP FUNCTION private.guard_erased_identity_access();
DROP FUNCTION private.erase_identity_access();
DROP TRIGGER parties_end_identity_requests ON public.parties;
DROP TRIGGER authz_memberships_end_identity_access ON authz.memberships;
DROP FUNCTION private.end_identity_requests_on_lower_level();
DROP FUNCTION private.end_identity_access_with_membership();
DROP FUNCTION private.is_same_person(UUID, UUID);
DROP FUNCTION tenant_guard.live_identity_grant(UUID, UUID, UUID);
DROP FUNCTION tenant_guard.require_security_clearance(tenant_guard.command_context);
DROP FUNCTION tenant_guard.lock_live_staff(tenant_guard.command_context);
DROP FUNCTION authz.assignment_has_security_clearance(UUID);

DROP TABLE private.sensitive_read_audit;
DROP TABLE authz.identity_access_grants;
DROP TABLE authz.security_clearance_roles;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
