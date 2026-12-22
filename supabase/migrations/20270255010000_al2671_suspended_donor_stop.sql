-- EXPAND-EXCEPTION: Adds functions and replaces tenant_guard.cancel_recurring in place, keeping its signature, return shape, marks, owner and grants. Each REVOKE ALL covers only a function this migration creates, before its one grant; the final REVOKE removes only this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2671
-- AL-2671 / FR-02: a donor can stop their own monthly gift while the
-- organization is suspended.
--
-- Plan 5.5 "Tenant status by operation": "A donor can still cancel their own
-- monthly gift while the tenant is suspended, because the provider goes on
-- charging it. That cancellation is the one human command that accepts a
-- suspended tenant: it checks the donor membership and the account link
-- without the tenant-status condition. For a suspended tenant the donor
-- portal serves one page, the signed-in donor's live monthly gifts with the
-- cancel action, through a read function under the same rule."
--
-- Before this migration tenant_guard.cancel_recurring opened with
-- tenant_guard.begin_human_command, which refuses a tenant that is not
-- active (42501 'tenant_guard: tenant is not active'), and
-- private.recurring_donor refused it again. Nobody could stop a monthly gift
-- in a suspended organization while the provider kept charging it.
--
-- 1. tenant_guard.begin_donor_stop_command(uuid) is the opening of exactly
--    two commands. It is begin_human_command's no-capability path for a
--    donor assignment, with one difference: the tenant may be active or
--    suspended. It reads the status through private.share_lock_tenant, FOR
--    SHARE, so a closure cannot commit between the opening and the write.
--    A closed tenant is refused with the same message as before. Any other
--    role is refused. begin_human_command is unchanged.
-- 2. private.recurring_stop_donor resolves the donor through the account
--    link as private.recurring_donor does, admitting an active or suspended
--    tenant. private.recurring_donor is unchanged.
-- 3. tenant_guard.cancel_recurring opens with the new opening and resolves
--    the donor through the new helper. Everything after is unchanged: the
--    stop is recorded at once (stop_pending, cancel_at, cancel_kind 'donor')
--    and its cancel_subscription request is queued. The system worker
--    already claims that request for a suspended tenant
--    (tenant_guard.claim_recurring_op, 20270231010000).
-- 4. tenant_guard.donor_live_recurring_commitments and its public invoker
--    wrapper: the read the one remaining page uses. Same opening and helper;
--    it returns the donor's live gifts (active, past_due, stop_pending) from
--    private.recurring_donor_page, each with can_edit false.
-- 5. public.current_user_suspended_donor_assignments(): the signed-in
--    caller's live donor assignments in suspended organizations, so the
--    donor portal can send that donor to the one page and name the tenant
--    and assignment its two calls carry. It reveals only the caller's own
--    memberships.
--
-- Every other donor read and command still opens with begin_human_command
-- and is refused for a suspended tenant. Staff stops, closure and email-only
-- matches are out of scope.
--
-- Locks: metadata only, on the replaced function. No row is read or written.
-- lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. Nothing here is written to run twice: a run lost between its
-- COMMIT and its ledger row stops on the next run at its first CREATE
-- (tenant_guard.begin_donor_stop_command, 42723). This file has committed
-- when this read-only check is true: SELECT
-- to_regprocedure('tenant_guard.begin_donor_stop_command(uuid)') IS NOT NULL.
-- Then follow the steps of docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version, 20270255010000, in place of the section's own.
--
-- Down: rollback_20270255010000_al2671_suspended_donor_stop.sql restores
-- tenant_guard.cancel_recurring as 20270233010000 wrote it and drops the
-- functions added here. Revert the donor portal's suspended page first.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION tenant_guard.begin_donor_stop_command(p_tenant_id uuid)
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

  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE = '42501';
  END IF;

  -- Plan 5.5: the donor's own stop accepts a suspended tenant. A closed one,
  -- or any other status, is refused as begin_human_command refuses it.
  IF coalesce(private.share_lock_tenant(p_tenant_id), '') NOT IN ('active', 'suspended') THEN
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
ALTER FUNCTION tenant_guard.begin_donor_stop_command(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.begin_donor_stop_command(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.begin_donor_stop_command(uuid) TO tenant_guard;

CREATE FUNCTION private.recurring_stop_donor(p_tenant uuid, p_user_id uuid, p_assignment uuid)
RETURNS uuid LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_donor uuid;
BEGIN
  -- private.recurring_donor, admitting a suspended tenant as well.
  IF coalesce(private.share_lock_tenant(p_tenant), '') NOT IN ('active', 'suspended')
     OR NOT private.lock_donor_assignment(p_tenant,p_user_id) THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE='42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM authz.memberships m
       WHERE m.tenant_id=p_tenant AND m.user_id=p_user_id AND m.id=p_assignment
         AND m.role='donor' AND m.is_active AND m.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE='42501';
  END IF;
  v_donor := (SELECT d.id
    FROM public.account_links a JOIN public.donors d ON d.tenant_id=a.tenant_id AND d.party_id=a.party_id
    WHERE a.tenant_id=p_tenant AND a.user_id=p_user_id);
  RETURN v_donor;
END;
$$;
ALTER FUNCTION private.recurring_stop_donor(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.recurring_stop_donor(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.recurring_stop_donor(uuid, uuid, uuid) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.cancel_recurring(p_tenant uuid, p_group uuid, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_donor uuid;
BEGIN
  v_ctx := tenant_guard.begin_donor_stop_command(p_tenant);
  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE='42501';
  END IF;
  v_donor := private.recurring_stop_donor(p_tenant, v_ctx.actor_id, v_ctx.assignment_id);
  IF v_donor IS NULL THEN
    RAISE EXCEPTION 'Unknown gift' USING ERRCODE='P0002';
  END IF;
  RETURN private.queue_recurring_change(p_tenant,v_ctx.actor_id,v_donor,p_group,p_rev,p_key,
    'cancel_subscription','{}'::jsonb);
END;
$$;

CREATE FUNCTION tenant_guard.donor_live_recurring_commitments(p_tenant uuid, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_donor uuid;
  v_after uuid;
  v_after_current boolean;
BEGIN
  v_ctx := tenant_guard.begin_donor_stop_command(p_tenant);
  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE='42501';
  END IF;
  v_donor := private.recurring_stop_donor(p_tenant, v_ctx.actor_id, v_ctx.assignment_id);
  IF v_donor IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;
  v_after := (nullif(pg_catalog.current_setting('request.headers',true),'')::jsonb->>'x-asym-recurring-after')::uuid;
  v_after_current := (nullif(pg_catalog.current_setting('request.headers',true),'')::jsonb->>'x-asym-recurring-current')::boolean;
  -- Current gifts come first on every page, so a page holds every live gift
  -- before any history row: filtering keeps the live ones in order.
  RETURN (SELECT coalesce(pg_catalog.jsonb_agg(gift || pg_catalog.jsonb_build_object('can_edit', false) ORDER BY ord), '[]'::jsonb)
    FROM pg_catalog.jsonb_array_elements(private.recurring_donor_page(p_tenant, v_donor, p_limit, v_after, v_after_current))
      WITH ORDINALITY AS page(gift, ord)
   WHERE gift->>'status' IN ('active', 'past_due', 'stop_pending'));
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.donor_live_recurring_commitments(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.donor_live_recurring_commitments(uuid, integer) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.donor_live_recurring_commitments(p_tenant uuid, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.donor_live_recurring_commitments(p_tenant, p_limit);
END;
$$;
ALTER FUNCTION public.donor_live_recurring_commitments(uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.donor_live_recurring_commitments(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.donor_live_recurring_commitments(uuid, integer) TO authenticated;

CREATE FUNCTION public.current_user_suspended_donor_assignments()
RETURNS TABLE(id uuid, user_id uuid, tenant_id uuid, role text, staff_role text, is_tenant_admin boolean, updated_at timestamp with time zone)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT m.id, m.user_id, m.tenant_id, m.role::TEXT, m.staff_role::TEXT, m.is_tenant_admin, m.updated_at
    FROM authz.memberships AS m
    JOIN public.tenants AS t ON t.id = m.tenant_id
   WHERE m.user_id = auth.uid()
     AND m.role = 'donor'
     AND m.is_active AND m.revoked_at IS NULL
     AND t.status = 'suspended'
   ORDER BY m.tenant_id, m.id;
$$;
ALTER FUNCTION public.current_user_suspended_donor_assignments() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.current_user_suspended_donor_assignments() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_user_suspended_donor_assignments() TO authenticated;

COMMIT;
