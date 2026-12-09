-- AL-2910 (audit C2: Eve lockdown and definer hygiene; ADR-0241; audit 2 M-5, M-6).
--
-- M-5: 30 SECURITY DEFINER functions in public and private ran on a
-- non-empty search_path (public; public, private; public, pg_temp). Each body
-- already names every object it reaches with its schema (checked token by
-- token against the catalog of a fresh replay), so ALTER FUNCTION changes only
-- the search_path. Volatility, PARALLEL and SECURITY are restated exactly as
-- the catalog has them; owner, body, signature and EXECUTE grants are not
-- touched (ALTER FUNCTION keeps the ACL; nothing is revoked or re-granted).
-- Schema public loses CREATE for PUBLIC, anon and authenticated: only its
-- owner creates objects there. The catalog gate now fails any definer of the
-- application schemas without search_path = ''.
--
-- M-6: public.has_eve_policy_permission and public.assert_eve_launch_profile
-- keep their signatures, owner, grants and every other branch. Inside a
-- signed-in request their super_admin branch now holds only when the signed-in
-- person is that listed operator on a session verified with a second factor
-- (aal2); a role string handed down a signed-in call no longer lends it. A
-- call with no signed-in person (the service key, which the production build
-- still uses after its own aal2 operator check, until the AL-2681 C build is
-- promoted) keeps today's rule; removing that case is a contract step for a
-- later release.
--
-- Down (operator last resort; run in a single transaction, then notify PostgREST;
-- the CREATE revoke on schema public is left in place, since no role of the
-- application creates objects there):
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   ALTER FUNCTION private.create_crm_table_named_view(uuid, uuid, text, text, boolean, integer, text, jsonb) SET search_path = public;
--   ALTER FUNCTION private.delete_crm_table_named_view(uuid, uuid, text, text, text) SET search_path = public;
--   ALTER FUNCTION private.save_crm_tenant_table_default(uuid, text, text, boolean, integer, jsonb, uuid, boolean) SET search_path = public;
--   ALTER FUNCTION private.save_crm_user_table_preference(uuid, uuid, text, text, boolean, integer, jsonb) SET search_path = public;
--   ALTER FUNCTION private.seed_support_hub_defaults(uuid, text, text, text, text) SET search_path = public, private;
--   ALTER FUNCTION private.update_crm_table_named_view(uuid, uuid, text, text, text, boolean, boolean, boolean, integer, text, boolean, jsonb, boolean) SET search_path = public;
--   ALTER FUNCTION public.activate_eve_model_policy(uuid, uuid, uuid, text, uuid, text, uuid, text, text) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.append_eve_admin_memory_audit(uuid, uuid, text, uuid, text, text, text, text, text, text, jsonb, jsonb, text) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.append_eve_approval_budget_audit(uuid, uuid, text, uuid, text, text, text, text, text, text, text, text, text, text) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.append_eve_model_policy_audit(uuid, uuid, text, uuid, text, text, text, text, bigint, text, text, text, jsonb, jsonb, text) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.assert_eve_admin_memory_owner(uuid, uuid) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.assert_eve_model_policy_change_allowed() SET search_path = public, pg_temp;
--   ALTER FUNCTION public.assert_eve_policy_actor_tenant(uuid, uuid) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.consult_eve_approval_budget_policy(text, text, uuid, uuid, uuid, text, uuid, text, uuid, text, text) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.consult_eve_approval_budget_policy_legacy(text, text, uuid, uuid, uuid, text, uuid, text, uuid, text, text) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.create_eve_admin_memory(text, text, text, text, text, uuid, text, uuid, text, uuid, text, text) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.create_eve_model_budget_override(uuid, text, text, bigint, bigint, bigint, bigint, timestamp with time zone, text, uuid, text, uuid, text, uuid, text, text) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.create_eve_model_policy_draft(jsonb, text, uuid, text, uuid, text, uuid, text, text) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.decide_eve_policy_approval(uuid, boolean, text, uuid, text, uuid, text, uuid, text, text) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.delete_eve_admin_memory(uuid, bigint, uuid, text, uuid, text, uuid, text, text) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.enforce_contribution_notification_tenant_refs() SET search_path = public;
--   ALTER FUNCTION public.enforce_contribution_operation_tenant_refs() SET search_path = public;
--   ALTER FUNCTION public.ensure_contribution_approval_sla_notifications(uuid, uuid, text, timestamp with time zone, jsonb, jsonb) SET search_path = public;
--   ALTER FUNCTION public.evaluate_eve_model_policy_draft(uuid, text, text, jsonb, uuid, text, uuid, text, uuid, text, text) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.record_eve_policy_decision(uuid, uuid, uuid, text, uuid, text, text, text, text, text, text, text, text, text, uuid, uuid) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.request_eve_policy_approval(text, text, uuid, text, uuid, text, uuid, text, text) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.rollback_eve_model_policy(uuid, uuid, text, uuid, text, uuid, text, text) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.set_eve_admin_memory_auto_save(text, boolean, uuid, text, uuid, text, uuid, text, text) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.set_eve_kill_switch(text, boolean, bigint, uuid, text, uuid, text, uuid, text, text, text) SET search_path = public, pg_temp;
--   ALTER FUNCTION public.update_eve_admin_memory(uuid, bigint, text, text, text, uuid, text, uuid, text, uuid, text, text) SET search_path = public, pg_temp;
--   CREATE OR REPLACE FUNCTION public.has_eve_policy_permission(p_tenant_id uuid, p_profile_id uuid, p_actor_role text, p_permission text)
--    RETURNS boolean
--    LANGUAGE sql
--    STABLE SECURITY DEFINER
--    SET search_path TO ''
--   AS $function$
--       SELECT EXISTS (
--           SELECT 1 FROM public.profiles AS p
--           WHERE p_actor_role = 'super_admin'
--             AND p.id = p_profile_id
--             AND private.is_platform_operator(p.user_id)
--       ) OR EXISTS (
--           SELECT 1 FROM public.eve_policy_permission_grants
--           WHERE tenant_id = p_tenant_id AND profile_id = p_profile_id
--             AND permission = p_permission AND is_active
--       );
--   $function$;
--   CREATE OR REPLACE FUNCTION public.assert_eve_launch_profile(p_tenant_id uuid, p_profile_id uuid, p_required_role text DEFAULT NULL::text)
--    RETURNS void
--    LANGUAGE plpgsql
--    SECURITY DEFINER
--    SET search_path TO ''
--   AS $function$
--   BEGIN
--     IF p_required_role = 'super_admin' THEN
--       -- A platform operator with a live row in the tenant (WP2c).
--       IF NOT EXISTS (
--         SELECT 1
--           FROM public.profiles AS p
--           JOIN authz.memberships AS m ON m.user_id = p.user_id
--          WHERE p.id = p_profile_id
--            AND m.tenant_id = p_tenant_id
--            AND m.is_active
--            AND m.revoked_at IS NULL
--            AND private.is_platform_operator(p.user_id)
--       ) THEN
--         RAISE EXCEPTION 'eve_launch_profile_tenant_mismatch';
--       END IF;
--       RETURN;
--     END IF;
--
--     IF NOT EXISTS (
--       SELECT 1
--         FROM public.profiles AS p
--         JOIN authz.memberships AS m ON m.user_id = p.user_id
--        WHERE p.id = p_profile_id
--          AND m.tenant_id = p_tenant_id
--          AND m.is_active
--          AND m.revoked_at IS NULL
--          AND (
--            p_required_role IS NULL
--            OR (p_required_role = 'admin'
--                AND m.role = 'staff'::authz.membership_role
--                AND m.is_tenant_admin)
--            OR (p_required_role IN ('staff', 'donor', 'missionary')
--                AND m.role::TEXT = p_required_role)
--          )
--     ) THEN
--       RAISE EXCEPTION 'eve_launch_profile_tenant_mismatch';
--     END IF;
--   END;
--   $function$;
--   COMMIT;
--   NOTIFY pgrst, 'reload schema';

ALTER FUNCTION private.create_crm_table_named_view(uuid, uuid, text, text, boolean, integer, text, jsonb)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION private.delete_crm_table_named_view(uuid, uuid, text, text, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION private.save_crm_tenant_table_default(uuid, text, text, boolean, integer, jsonb, uuid, boolean)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION private.save_crm_user_table_preference(uuid, uuid, text, text, boolean, integer, jsonb)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION private.seed_support_hub_defaults(uuid, text, text, text, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION private.update_crm_table_named_view(uuid, uuid, text, text, text, boolean, boolean, boolean, integer, text, boolean, jsonb, boolean)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.activate_eve_model_policy(uuid, uuid, uuid, text, uuid, text, uuid, text, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.append_eve_admin_memory_audit(uuid, uuid, text, uuid, text, text, text, text, text, text, jsonb, jsonb, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.append_eve_approval_budget_audit(uuid, uuid, text, uuid, text, text, text, text, text, text, text, text, text, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.append_eve_model_policy_audit(uuid, uuid, text, uuid, text, text, text, text, bigint, text, text, text, jsonb, jsonb, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.assert_eve_admin_memory_owner(uuid, uuid)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.assert_eve_model_policy_change_allowed()
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.assert_eve_policy_actor_tenant(uuid, uuid)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.consult_eve_approval_budget_policy(text, text, uuid, uuid, uuid, text, uuid, text, uuid, text, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.consult_eve_approval_budget_policy_legacy(text, text, uuid, uuid, uuid, text, uuid, text, uuid, text, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.create_eve_admin_memory(text, text, text, text, text, uuid, text, uuid, text, uuid, text, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.create_eve_model_budget_override(uuid, text, text, bigint, bigint, bigint, bigint, timestamp with time zone, text, uuid, text, uuid, text, uuid, text, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.create_eve_model_policy_draft(jsonb, text, uuid, text, uuid, text, uuid, text, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.decide_eve_policy_approval(uuid, boolean, text, uuid, text, uuid, text, uuid, text, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.delete_eve_admin_memory(uuid, bigint, uuid, text, uuid, text, uuid, text, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.enforce_contribution_notification_tenant_refs()
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.enforce_contribution_operation_tenant_refs()
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.ensure_contribution_approval_sla_notifications(uuid, uuid, text, timestamp with time zone, jsonb, jsonb)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.evaluate_eve_model_policy_draft(uuid, text, text, jsonb, uuid, text, uuid, text, uuid, text, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.record_eve_policy_decision(uuid, uuid, uuid, text, uuid, text, text, text, text, text, text, text, text, text, uuid, uuid)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.request_eve_policy_approval(text, text, uuid, text, uuid, text, uuid, text, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.rollback_eve_model_policy(uuid, uuid, text, uuid, text, uuid, text, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.set_eve_admin_memory_auto_save(text, boolean, uuid, text, uuid, text, uuid, text, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.set_eve_kill_switch(text, boolean, bigint, uuid, text, uuid, text, uuid, text, text, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

ALTER FUNCTION public.update_eve_admin_memory(uuid, bigint, text, text, text, uuid, text, uuid, text, uuid, text, text)
  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
  SET search_path = '';

REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.has_eve_policy_permission(p_tenant_id uuid, p_profile_id uuid, p_actor_role text, p_permission text)
 RETURNS boolean
 LANGUAGE sql
 CALLED ON NULL INPUT STABLE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    SELECT EXISTS (
        SELECT 1 FROM public.profiles AS p
        WHERE p_actor_role = 'super_admin'
          AND p.id = p_profile_id
          AND private.is_platform_operator(p.user_id)
          AND (tenant_guard.caller_id() IS NULL
              OR (p.user_id = tenant_guard.caller_id()
                  AND COALESCE(tenant_guard.request_claims() ->> 'aal', '') = 'aal2'))
    ) OR EXISTS (
        SELECT 1 FROM public.eve_policy_permission_grants
        WHERE tenant_id = p_tenant_id AND profile_id = p_profile_id
          AND permission = p_permission AND is_active
    );
$function$;

CREATE OR REPLACE FUNCTION public.assert_eve_launch_profile(p_tenant_id uuid, p_profile_id uuid, p_required_role text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 CALLED ON NULL INPUT VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF p_required_role = 'super_admin' THEN
    -- A platform operator with a live row in the tenant (WP2c).
    IF NOT EXISTS (
      SELECT 1
        FROM public.profiles AS p
        JOIN authz.memberships AS m ON m.user_id = p.user_id
       WHERE p.id = p_profile_id
         AND m.tenant_id = p_tenant_id
         AND m.is_active
         AND m.revoked_at IS NULL
         AND private.is_platform_operator(p.user_id)
         AND (tenant_guard.caller_id() IS NULL
              OR (p.user_id = tenant_guard.caller_id()
                  AND COALESCE(tenant_guard.request_claims() ->> 'aal', '') = 'aal2'))
    ) THEN
      RAISE EXCEPTION 'eve_launch_profile_tenant_mismatch';
    END IF;
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.profiles AS p
      JOIN authz.memberships AS m ON m.user_id = p.user_id
     WHERE p.id = p_profile_id
       AND m.tenant_id = p_tenant_id
       AND m.is_active
       AND m.revoked_at IS NULL
       AND (
         p_required_role IS NULL
         OR (p_required_role = 'admin'
             AND m.role = 'staff'::authz.membership_role
             AND m.is_tenant_admin)
         OR (p_required_role IN ('staff', 'donor', 'missionary')
             AND m.role::TEXT = p_required_role)
       )
  ) THEN
    RAISE EXCEPTION 'eve_launch_profile_tenant_mismatch';
  END IF;
END;
$function$;
