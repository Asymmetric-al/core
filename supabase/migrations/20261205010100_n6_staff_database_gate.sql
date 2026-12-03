BEGIN;

CREATE FUNCTION private.staff_request_session_id()
RETURNS uuid LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = '' AS $$
  SELECT CASE WHEN pg_catalog.pg_input_is_valid(claim, 'uuid') THEN claim::uuid END
  FROM (SELECT NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id' AS claim) AS claims;
$$;
ALTER FUNCTION private.staff_request_session_id() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.staff_request_session_id() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.staff_request_session_id() TO tenant_guard;

CREATE OR REPLACE FUNCTION authz.request_assignment(OUT membership_id uuid, OUT tenant_id uuid, OUT role authz.membership_role, OUT staff_role authz.staff_role, OUT is_tenant_admin boolean)
 RETURNS record
 LANGUAGE plpgsql
 STABLE PARALLEL SAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user UUID := auth.uid();
  v_tenant UUID := authz.request_tenant_id();
  v_named UUID := authz.request_assignment_id();
  v_rows BIGINT;
BEGIN
  IF v_user IS NULL OR v_tenant IS NULL THEN
    RETURN;
  END IF;

  -- One live row of the caller there, the named one if a row is named; the
  -- window count sees every match, so several unnamed rows resolve nothing.
  SELECT m.id, m.tenant_id, m.role, m.staff_role, m.is_tenant_admin,
         pg_catalog.count(*) OVER ()
    INTO membership_id, tenant_id, role, staff_role, is_tenant_admin, v_rows
    FROM authz.memberships AS m
    JOIN public.tenants AS t ON t.id = m.tenant_id AND t.status = 'active'
   WHERE m.user_id = v_user
     AND m.tenant_id = v_tenant
     AND m.is_active
     AND m.revoked_at IS NULL
     AND (v_named IS NULL OR m.id = v_named)
   LIMIT 1;

  IF v_rows IS DISTINCT FROM 1 OR (
    role = 'staff' AND NOT private.staff_session_is_current(v_user, private.staff_request_session_id())
  ) THEN
    membership_id := NULL;
    tenant_id := NULL;
    role := NULL;
    staff_role := NULL;
    is_tenant_admin := NULL;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION authz.caller_assignment(
  p_tenant_id UUID,
  p_role authz.membership_role
)
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_user UUID := auth.uid();
  v_tenant UUID := authz.request_tenant_id();
  v_named UUID := tenant_guard.request_assignment_id();
  v_id UUID;
  v_role authz.membership_role;
  v_rows BIGINT;
BEGIN
  IF v_user IS NULL OR p_tenant_id IS NULL OR p_role IS NULL THEN
    RETURN NULL;
  END IF;
  IF v_tenant IS NULL OR v_tenant <> p_tenant_id THEN
    RETURN NULL;
  END IF;

  SELECT m.id, m.role, pg_catalog.count(*) OVER ()
    INTO v_id, v_role, v_rows
    FROM authz.memberships AS m
    JOIN public.tenants AS t ON t.id = m.tenant_id AND t.status = 'active'
   WHERE m.user_id = v_user
     AND m.tenant_id = p_tenant_id
     AND m.is_active
     AND m.revoked_at IS NULL
     AND (v_named IS NULL OR m.id = v_named)
   LIMIT 1;

  IF v_rows IS DISTINCT FROM 1 OR v_role IS DISTINCT FROM p_role OR (
    v_role = 'staff' AND NOT private.staff_session_is_current(v_user, private.staff_request_session_id())
  ) THEN
    RETURN NULL;
  END IF;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION authz.caller_tenant_ids()
RETURNS SETOF UUID
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT DISTINCT m.tenant_id
    FROM authz.memberships AS m
    JOIN public.tenants AS t ON t.id = m.tenant_id AND t.status = 'active'
   WHERE m.user_id = auth.uid()
     AND m.is_active
     AND m.revoked_at IS NULL
     AND (m.role <> 'staff' OR (SELECT private.staff_session_is_current(auth.uid(), private.staff_request_session_id())));
$$;

-- Command callers can select a donor assignment while holding a staff role elsewhere.
CREATE FUNCTION private.staff_session_required(p_user uuid, p_session uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM authz.memberships m JOIN public.tenants t ON t.id = m.tenant_id
    WHERE m.user_id = p_user AND m.is_active AND m.revoked_at IS NULL
      AND m.role = 'staff' AND t.status = 'active'
  ) OR EXISTS (SELECT 1 FROM private.staff_sessions WHERE session_id = p_session);
$$;
ALTER FUNCTION private.staff_session_required(uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.staff_session_required(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.staff_session_required(uuid,uuid) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.begin_human_command(p_tenant_id uuid, p_capability text DEFAULT NULL::text)
 RETURNS tenant_guard.command_context
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_actor UUID := tenant_guard.caller_id();
  v_named UUID := tenant_guard.request_assignment_id();
  v_ctx tenant_guard.command_context;
  v_session UUID;
  v_live INTEGER;
  v_request_tenant_id UUID;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: a human command needs a signed-in caller'
      USING ERRCODE = '42501';
  END IF;

  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: tenant id is required'
      USING ERRCODE = '22004';
  END IF;

  IF p_capability IS NOT NULL AND pg_catalog.btrim(p_capability) = '' THEN
    RAISE EXCEPTION 'tenant_guard: a capability name is required'
      USING ERRCODE = '22023';
  END IF;

  IF v_named IS NOT NULL THEN
    SELECT v_actor, m.tenant_id, m.id, m.role::TEXT, m.staff_role::TEXT, m.is_tenant_admin
      INTO v_ctx
      FROM authz.memberships AS m
     WHERE m.id = v_named
       AND m.user_id = v_actor
       AND m.tenant_id = p_tenant_id
       AND m.is_active
       AND m.revoked_at IS NULL;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'tenant_guard: the selected assignment is not a live assignment of the caller in this tenant'
        USING ERRCODE = '42501';
    END IF;
  ELSE
    SELECT pg_catalog.count(*)::INTEGER
      INTO v_live
      FROM authz.memberships AS m
     WHERE m.user_id = v_actor
       AND m.tenant_id = p_tenant_id
       AND m.is_active
       AND m.revoked_at IS NULL;

    IF v_live = 0 THEN
      RAISE EXCEPTION 'tenant_guard: the caller has no live assignment in this tenant'
        USING ERRCODE = '42501';
    END IF;

    IF v_live > 1 THEN
      RAISE EXCEPTION 'tenant_guard: the caller has several live assignments in this tenant and the request names none'
        USING ERRCODE = '42501';
    END IF;

    SELECT v_actor, m.tenant_id, m.id, m.role::TEXT, m.staff_role::TEXT, m.is_tenant_admin
      INTO v_ctx
      FROM authz.memberships AS m
     WHERE m.user_id = v_actor
       AND m.tenant_id = p_tenant_id
       AND m.is_active
       AND m.revoked_at IS NULL;
  END IF;

  v_session := private.staff_request_session_id();
  IF private.staff_session_required(v_actor, v_session) AND NOT private.staff_session_is_current(v_actor, v_session) THEN
    RAISE EXCEPTION 'Staff verification required.' USING ERRCODE = '42501', HINT = 'SESSION_EXPIRED';
  END IF;

  IF p_capability IS NOT NULL
     AND NOT (p_capability = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM authz.caller_tenant_ids() AS active(id) WHERE active.id = p_tenant_id) THEN
    RAISE EXCEPTION 'tenant_guard: tenant is not active' USING ERRCODE = '42501';
  END IF;

  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;

  IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM v_ctx.tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
      USING ERRCODE = '42501';
  END IF;

  PERFORM tenant_guard.enter(v_ctx.tenant_id);
  RETURN v_ctx;
END;
$function$;

CREATE FUNCTION private.require_fresh_staff_proof(p_tenant_id uuid, p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_session uuid := private.staff_request_session_id();
BEGIN
  IF private.staff_proof_is_fresh(p_tenant_id, p_user_id, v_session) THEN RETURN; END IF;
  IF NOT private.staff_session_is_current(p_user_id, v_session) THEN
    RAISE EXCEPTION 'Staff verification required.' USING ERRCODE = '42501', HINT = 'SESSION_EXPIRED';
  END IF;
  RAISE EXCEPTION 'Staff verification required.' USING ERRCODE = '42501', HINT = 'FRESH_PROOF_REQUIRED';
END $$;
ALTER FUNCTION private.require_fresh_staff_proof(uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.require_fresh_staff_proof(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.require_fresh_staff_proof(uuid,uuid) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $guarded_commands$
DECLARE
  entry record;
  definition text;
  admission text;
BEGIN
  FOR entry IN
    SELECT * FROM (VALUES
      ('tenant_guard.activate_domain(uuid,text)'::regprocedure, 'sites.manage'),
      ('tenant_guard.begin_payment_account_onboarding(uuid,uuid,boolean,text)'::regprocedure, 'payments.manage_account'),
      ('tenant_guard.cancel_domain_verification(uuid,uuid)'::regprocedure, 'sites.manage'),
      ('tenant_guard.change_membership_role(uuid,uuid,text,text,boolean,text,timestamp with time zone)'::regprocedure, 'people.manage_members'),
      ('tenant_guard.create_site(uuid,text)'::regprocedure, 'sites.manage'),
      ('tenant_guard.designate_home(uuid,text)'::regprocedure, 'sites.manage'),
      ('tenant_guard.invite_member(uuid,text,text,text,boolean,text)'::regprocedure, 'people.manage_members'),
      ('tenant_guard.invite_worker(uuid,text,uuid,text,text,text,text,uuid,text)'::regprocedure, 'people.manage_members'),
      ('tenant_guard.revoke_membership(uuid,uuid,text)'::regprocedure, 'people.manage_members'),
      ('tenant_guard.revoke_membership_invitation(uuid,uuid,text)'::regprocedure, 'people.manage_members'),
      ('tenant_guard.set_account_brand(uuid,text)'::regprocedure, 'sites.manage'),
      ('tenant_guard.set_legal_entity_tax_id(uuid,uuid,text,text)'::regprocedure, 'payments.manage_account'),
      ('tenant_guard.set_site_status(uuid,uuid,text)'::regprocedure, 'sites.manage'),
      ('tenant_guard.start_domain_verification(uuid,text,uuid,text[],text)'::regprocedure, 'sites.manage'),
      ('tenant_guard.touch_domain_verification_check(uuid,uuid)'::regprocedure, 'sites.manage')
    ) AS guarded(signature, capability)
  LOOP
    admission := pg_catalog.format('v_ctx := tenant_guard.begin_human_command(p_tenant_id, %L);', entry.capability);
    SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT definition
    FROM pg_catalog.pg_proc p
    WHERE p.oid = entry.signature
      AND p.proowner = 'tenant_guard'::regrole
      AND p.prosecdef
      AND pg_catalog.rtrim(pg_catalog.split_part(p.prosrc, admission, 1)) ~ 'BEGIN[[:space:]]*$'
      AND pg_catalog.array_length(pg_catalog.string_to_array(p.prosrc, admission), 1) = 2;
    EXECUTE pg_catalog.replace(definition, admission, admission ||
      E'\n  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);');
  END LOOP;
END $guarded_commands$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
