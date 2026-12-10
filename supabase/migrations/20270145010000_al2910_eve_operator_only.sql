-- AL-2910 close-out: Eve answers only a verified platform operator (ADR-0241).
-- ADR-0241:23-24: every Eve endpoint enforces a verified
-- authz.platform_operators identity with MFA, and tenantAdministrator grants
-- zero read or write access to Eve governance state, run summaries, model
-- policies or release switches. #3136 enforced that on the HTTP routes; this
-- migration enforces it in the database.
--
-- Expand-only. It adds two functions:
--   tenant_guard.begin_eve_operator_command(uuid), the opening of every Eve
--     human command: begin_human_command for the organization (no
--     capability); then the operator check platform.require_operator() makes,
--     refusing (42501, 'platform: ...') a caller who is not signed in, is not
--     on the operator list, or whose session has no second factor (aal2);
--     then the caller's live staff row in the organization must carry the
--     administrator flag (42501). It reads the caller and the claims through
--     the helpers the guard role already holds, so the guard gains no reach;
--   authz.caller_is_verified_operator(), the row predicate: the signed-in
--     caller is on the operator list and the session is aal2, read as
--     public.assert_eve_launch_profile reads it.
-- It replaces whole, with every mark restated from the catalog of a fresh
-- replay:
--   the 34 tenant_guard Eve commands and reads that opened with
--     begin_human_command(p_tenant_id, 'eve.manage'); only that call changes,
--     to begin_eve_operator_command(p_tenant_id);
--   authz.assignment_capabilities(uuid), without the row that gave
--     tenant_administration eve.manage; no bundle holds it now, as in
--     packages/auth/capabilities/bundles.ts;
--   private.eve_launch_operator_profile(uuid, uuid), which the platform
--     launch commands (each already behind platform.require_operator()) call
--     for the operator's organization profile: it asked for eve.manage and
--     now asks for the administrator flag eve.manage stood for.
--   public.set_eve_release_safety_control, retaining only the M-6 operator path.
-- It changes the 29 eve_admin_select read policies to admit the request's
-- organization administrator only when that caller is a verified operator
-- on an aal2 session; the five owner-scoped tables keep their owner check.
-- No grant widens: authenticated gains EXECUTE on the row predicate alone,
-- and the guard role on its own opening.
--
-- Check begins
-- SELECT
--   (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--     WHERE n.nspname = 'tenant_guard'
--       AND strpos(p.prosrc, 'begin_eve_operator_command(p_tenant_id)') > 0
--       AND p.proname <> 'begin_eve_operator_command') AS eve_operator_commands,
--   (SELECT count(*) FROM pg_proc p
--     WHERE strpos(p.prosrc, 'eve.manage') > 0) AS eve_manage_bodies,
--   (SELECT count(*) FROM pg_policies
--     WHERE schemaname = 'public' AND policyname = 'eve_admin_select'
--       AND qual ~ 'caller_is_verified_operator') AS operator_policies,
--   (SELECT count(*) FROM pg_policies
--     WHERE schemaname = 'public' AND qual ~ 'eve\.manage') AS eve_manage_policies;
-- -- Expected: 34, 0, 29, 0.
-- Check ends
--
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
--
-- -- The 34 commands open with begin_human_command(p_tenant_id, 'eve.manage')
-- -- again; each body is otherwise the one this migration wrote.
-- GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
-- SET LOCAL ROLE tenant_guard;
-- DO $down$
-- DECLARE
--   v_fn regprocedure;
--   v_def text;
-- BEGIN
--   FOR v_fn IN
--     SELECT p.oid::regprocedure
--       FROM pg_proc p
--       JOIN pg_namespace n ON n.oid = p.pronamespace
--      WHERE n.nspname = 'tenant_guard'
--        AND p.proowner = 'tenant_guard'::regrole
--        AND strpos(p.prosrc, 'tenant_guard.begin_eve_operator_command(p_tenant_id)') > 0
--   LOOP
--     v_def := pg_catalog.replace(
--       pg_catalog.pg_get_functiondef(v_fn),
--       'tenant_guard.begin_eve_operator_command(p_tenant_id)',
--       'tenant_guard.begin_human_command(p_tenant_id, ''eve.manage'')');
--     EXECUTE v_def;
--   END LOOP;
-- END;
-- $down$;
-- RESET ROLE;
-- REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--
-- CREATE OR REPLACE FUNCTION authz.assignment_capabilities(p_assignment_id uuid)
--  RETURNS text[]
--  LANGUAGE sql
--  STABLE PARALLEL SAFE
--  SECURITY INVOKER
--  SET search_path TO ''
-- AS $function$
--   WITH assignment AS (
--     SELECT m.role, m.staff_role, m.is_tenant_admin
--       FROM authz.memberships AS m
--      WHERE m.id = p_assignment_id
--        AND m.is_active
--        AND m.revoked_at IS NULL
--   ),
--   subject (key) AS (
--     SELECT CASE a.role
--              WHEN 'staff' THEN 'staff:' || a.staff_role::TEXT
--              ELSE 'member:' || a.role::TEXT
--            END
--       FROM assignment AS a
--     UNION ALL
--     SELECT 'tenant_admin'
--       FROM assignment AS a
--      WHERE a.is_tenant_admin
--   ),
--   -- ROLE_DEFAULT_BUNDLES. member:donor holds no bundle; member:missionary holds missionary_partners.
--   subject_bundle (subject, bundle) AS (
--     VALUES
--       ('staff:finance', 'staff_base'),
--       ('staff:finance', 'staff_finance'),
--       ('staff:mobilizer', 'staff_base'),
--       ('staff:mobilizer', 'staff_mobilizer'),
--       ('staff:development', 'staff_base'),
--       ('staff:development', 'staff_development'),
--       ('staff:hr', 'staff_base'),
--       ('staff:hr', 'staff_hr'),
--       ('staff:member_care', 'staff_base'),
--       ('staff:member_care', 'staff_member_care'),
--       ('tenant_admin', 'staff_base'),
--       ('tenant_admin', 'contribution_admin'),
--       ('tenant_admin', 'permissions_proposer'),
--       ('tenant_admin', 'tenant_administration'),
--       ('member:missionary', 'missionary_partners')
--   ),
--   -- CAPABILITY_BUNDLES, for the bundles a subject holds.
--   bundle_capability (bundle, capability) AS (
--     VALUES
--       ('staff_base', 'admin.dashboard.access'),
--       ('staff_base', 'admin.crm.manage'),
--       ('staff_base', 'admin.gifts.manage'),
--       ('staff_base', 'admin.reports.view'),
--
--       ('staff_finance', 'web_studio.edit'),
--       ('staff_finance', 'updates.review'),
--       ('staff_finance', 'contributions.view_detail'),
--       ('staff_finance', 'contributions.request_corrections'),
--       ('staff_finance', 'contributions.manage_table_preferences'),
--       ('staff_finance', 'contributions.apply_corrections'),
--       ('staff_finance', 'contributions.manage_receipts'),
--       ('staff_finance', 'contributions.retry_crm_post'),
--
--       ('staff_mobilizer', 'web_studio.edit'),
--       ('staff_mobilizer', 'updates.review'),
--       ('staff_mobilizer', 'contributions.view_detail'),
--       ('staff_mobilizer', 'contributions.request_corrections'),
--       ('staff_mobilizer', 'contributions.manage_table_preferences'),
--
--       ('staff_development', 'web_studio.edit'),
--       ('staff_development', 'updates.review'),
--       ('staff_development', 'contributions.view_detail'),
--       ('staff_development', 'contributions.request_corrections'),
--       ('staff_development', 'contributions.manage_table_preferences'),
--       ('staff_development', 'web_studio.publish'),
--
--       ('staff_hr', 'web_studio.edit'),
--       ('staff_hr', 'updates.review'),
--       ('staff_hr', 'contributions.view_detail'),
--       ('staff_hr', 'contributions.request_corrections'),
--       ('staff_hr', 'contributions.manage_table_preferences'),
--
--       ('staff_member_care', 'web_studio.edit'),
--       ('staff_member_care', 'updates.review'),
--       ('staff_member_care', 'contributions.view_detail'),
--       ('staff_member_care', 'contributions.request_corrections'),
--       ('staff_member_care', 'contributions.manage_table_preferences'),
--       ('staff_member_care', 'care.access'),
--
--       ('contribution_admin', 'contributions.view_detail'),
--       ('contribution_admin', 'contributions.request_corrections'),
--       ('contribution_admin', 'contributions.manage_table_preferences'),
--       ('contribution_admin', 'contributions.apply_corrections'),
--       ('contribution_admin', 'contributions.manage_receipts'),
--       ('contribution_admin', 'contributions.retry_crm_post'),
--       ('contribution_admin', 'contributions.approve_corrections'),
--       ('contribution_admin', 'contributions.run_refunds'),
--       ('contribution_admin', 'contributions.use_provider_actions'),
--       ('contribution_admin', 'contributions.manage_settings'),
--       ('contribution_admin', 'crm.gift_history.manage_view_defaults'),
--
--       ('permissions_proposer', 'permissions.view'),
--       ('permissions_proposer', 'permissions.propose_widening'),
--
--       ('tenant_administration', 'people.manage_members'),
--       ('tenant_administration', 'people.erase'),
--       ('tenant_administration', 'sites.manage'),
--       ('tenant_administration', 'payments.manage_account'),
--       ('tenant_administration', 'web_studio.publish'),
--       ('tenant_administration', 'safety.restrict_publication'),
--       ('tenant_administration', 'imports.commit'),
--       ('tenant_administration', 'eve.manage'),
--
--       ('missionary_partners', 'partners.add')
--   )
--   SELECT COALESCE(
--            pg_catalog.array_agg(DISTINCT bc.capability COLLATE "C" ORDER BY bc.capability COLLATE "C"),
--            ARRAY[]::TEXT[]
--          )
--     FROM subject AS s
--     JOIN subject_bundle AS sb ON sb.subject = s.key
--     JOIN bundle_capability AS bc ON bc.bundle = sb.bundle;
-- $function$;
--
-- CREATE OR REPLACE FUNCTION private.eve_launch_operator_profile(p_tenant_id uuid, p_operator uuid)
--  RETURNS uuid
--  LANGUAGE plpgsql
--  STABLE SECURITY DEFINER
--  SET search_path TO ''
-- AS $function$
-- DECLARE
--   v_assignment UUID;
--   v_profile UUID;
-- BEGIN
--   IF p_tenant_id IS NULL OR p_operator IS NULL THEN
--     RAISE EXCEPTION 'eve: the organization asked for must be the request''s own organization'
--       USING ERRCODE = '42501';
--   END IF;
--
--   BEGIN
--     v_assignment := authz.caller_assignment(p_tenant_id, 'staff');
--   EXCEPTION WHEN invalid_text_representation THEN
--     v_assignment := NULL;
--   END;
--
--   IF v_assignment IS NULL
--      AND EXISTS (
--        SELECT 1
--          FROM authz.memberships AS m
--          JOIN public.tenants AS t ON t.id = m.tenant_id AND t.status = 'active'
--         WHERE m.user_id = p_operator
--           AND m.tenant_id = p_tenant_id
--           AND m.role = 'staff'
--           AND m.is_active
--           AND m.revoked_at IS NULL
--      )
--      AND NOT EXISTS (
--        SELECT 1 FROM authz.caller_tenant_ids() AS live(id) WHERE live.id = p_tenant_id
--      ) THEN
--     RAISE EXCEPTION 'Staff verification required.' USING ERRCODE = '42501', HINT = 'SESSION_EXPIRED';
--   END IF;
--
--   IF v_assignment IS NULL
--      OR NOT EXISTS (
--        SELECT 1
--          FROM authz.memberships AS m
--         WHERE m.id = v_assignment
--           AND m.user_id = p_operator
--      )
--      OR NOT ('eve.manage' = ANY (authz.assignment_capabilities(v_assignment))) THEN
--     RAISE EXCEPTION 'eve: the request has no live staff assignment of the caller in its own organization that holds eve.manage under a current session'
--       USING ERRCODE = '42501';
--   END IF;
--
--   v_profile := private.caller_profile_id();
--   IF v_profile IS NULL THEN
--     RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
--   END IF;
--   RETURN v_profile;
-- END;
-- $function$;
--
-- CREATE OR REPLACE FUNCTION public.set_eve_release_safety_control(p_tenant_id uuid, p_mode text, p_expected_state_version bigint, p_reason text, p_audit_id uuid, p_actor_id text, p_actor_profile_id uuid, p_actor_role text, p_initiator_type text, p_initiator_id text)
--  RETURNS jsonb
--  LANGUAGE plpgsql
--  VOLATILE
--  PARALLEL UNSAFE
--  SECURITY DEFINER
--  SET search_path TO ''
-- AS $function$
-- BEGIN
--   IF auth.role() <> 'service_role' THEN RAISE EXCEPTION 'eve_launch_service_role_required'; END IF;
--   IF p_mode NOT IN ('disable', 'emergency_off')
--     OR NOT public.is_eve_launch_safe_text(p_reason)
--   THEN RAISE EXCEPTION 'invalid_eve_release_safety_control'; END IF;
--   PERFORM public.assert_eve_launch_profile(p_tenant_id, p_actor_profile_id, p_actor_role);
--   IF p_mode = 'emergency_off' THEN
--     IF p_actor_role NOT IN ('admin', 'super_admin') THEN RAISE EXCEPTION 'eve_launch_safety_permission_required'; END IF;
--   ELSIF p_actor_role <> 'super_admin' THEN
--     RAISE EXCEPTION 'eve_launch_safety_permission_required';
--   END IF;
--   RETURN private.eve_release_stop(
--     p_tenant_id, p_mode, p_expected_state_version, p_reason, p_actor_id,
--     p_actor_profile_id, p_actor_role, NULL
--   );
-- END;
-- $function$;
--
-- ALTER POLICY eve_admin_select ON public.eve_action_approvals USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_admin_memory_entries USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds) AND (owner_profile_id IN ( SELECT authz.caller_profile_ids() AS caller_profile_ids))));
-- ALTER POLICY eve_admin_select ON public.eve_admin_memory_history USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds) AND (owner_profile_id IN ( SELECT authz.caller_profile_ids() AS caller_profile_ids))));
-- ALTER POLICY eve_admin_select ON public.eve_admin_memory_settings USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds) AND (owner_profile_id IN ( SELECT authz.caller_profile_ids() AS caller_profile_ids))));
-- ALTER POLICY eve_admin_select ON public.eve_ai_settings_grants USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_audit_events USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_budget_emergency_overrides USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_budget_usage_windows USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_engineering_findings USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_engineering_monitor_configs USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_engineering_monitor_runs USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_launch_manifests USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_launch_permission_grants USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_launch_records USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_launch_reviews USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_model_policies USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_notification_attempts USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_notification_channel_configs USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_notification_recipient_configs USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_notification_records USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_policy_decisions USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_replay_artifacts USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds) AND (owner_profile_id IN ( SELECT authz.caller_profile_ids() AS caller_profile_ids))));
-- ALTER POLICY eve_admin_select ON public.eve_retention_holds USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_retention_lifecycle_events USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_run_summaries USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_session_ownership USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds) AND (owner_profile_id IN ( SELECT authz.caller_profile_ids() AS caller_profile_ids))));
-- ALTER POLICY eve_admin_select ON public.eve_shared_context_claims USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_shared_context_conflicts USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
-- ALTER POLICY eve_admin_select ON public.eve_shared_context_resolutions USING (((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_holds('eve.manage'::text) AS assignment_holds)));
--
-- DROP FUNCTION IF EXISTS authz.caller_is_verified_operator();
-- DROP FUNCTION IF EXISTS tenant_guard.begin_eve_operator_command(uuid);
-- COMMIT;
-- SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ============================================================================
-- 1. The opening of every Eve human command
-- ============================================================================

CREATE FUNCTION tenant_guard.begin_eve_operator_command(p_tenant_id uuid)
RETURNS tenant_guard.command_context
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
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
  IF v_ctx.role IS DISTINCT FROM 'staff' OR NOT COALESCE(v_ctx.is_tenant_admin, false) THEN
    RAISE EXCEPTION 'eve: an Eve command needs the operator''s administrator row in this organization'
      USING ERRCODE = '42501';
  END IF;
  RETURN v_ctx;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.begin_eve_operator_command(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.begin_eve_operator_command(uuid) TO tenant_guard;

-- ============================================================================
-- 2. The row predicate of the Eve read policies
-- ============================================================================

CREATE FUNCTION authz.caller_is_verified_operator()
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(private.is_platform_operator(auth.uid()), false)
     AND COALESCE(auth.jwt() ->> 'aal', '') = 'aal2';
$$;

REVOKE ALL ON FUNCTION authz.caller_is_verified_operator()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.caller_is_verified_operator() TO authenticated;

-- ============================================================================
-- 3. eve.manage leaves tenant_administration: no bundle holds it
-- ============================================================================

CREATE OR REPLACE FUNCTION authz.assignment_capabilities(p_assignment_id uuid)
 RETURNS text[]
 LANGUAGE sql
 STABLE
 PARALLEL SAFE
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
  WITH assignment AS (
    SELECT m.role, m.staff_role, m.is_tenant_admin
      FROM authz.memberships AS m
     WHERE m.id = p_assignment_id
       AND m.is_active
       AND m.revoked_at IS NULL
  ),
  subject (key) AS (
    SELECT CASE a.role
             WHEN 'staff' THEN 'staff:' || a.staff_role::TEXT
             ELSE 'member:' || a.role::TEXT
           END
      FROM assignment AS a
    UNION ALL
    SELECT 'tenant_admin'
      FROM assignment AS a
     WHERE a.is_tenant_admin
  ),
  -- ROLE_DEFAULT_BUNDLES. member:donor holds no bundle; member:missionary holds missionary_partners.
  subject_bundle (subject, bundle) AS (
    VALUES
      ('staff:finance', 'staff_base'),
      ('staff:finance', 'staff_finance'),
      ('staff:mobilizer', 'staff_base'),
      ('staff:mobilizer', 'staff_mobilizer'),
      ('staff:development', 'staff_base'),
      ('staff:development', 'staff_development'),
      ('staff:hr', 'staff_base'),
      ('staff:hr', 'staff_hr'),
      ('staff:member_care', 'staff_base'),
      ('staff:member_care', 'staff_member_care'),
      ('tenant_admin', 'staff_base'),
      ('tenant_admin', 'contribution_admin'),
      ('tenant_admin', 'permissions_proposer'),
      ('tenant_admin', 'tenant_administration'),
      ('member:missionary', 'missionary_partners')
  ),
  -- CAPABILITY_BUNDLES, for the bundles a subject holds.
  bundle_capability (bundle, capability) AS (
    VALUES
      ('staff_base', 'admin.dashboard.access'),
      ('staff_base', 'admin.crm.manage'),
      ('staff_base', 'admin.gifts.manage'),
      ('staff_base', 'admin.reports.view'),

      ('staff_finance', 'web_studio.edit'),
      ('staff_finance', 'updates.review'),
      ('staff_finance', 'contributions.view_detail'),
      ('staff_finance', 'contributions.request_corrections'),
      ('staff_finance', 'contributions.manage_table_preferences'),
      ('staff_finance', 'contributions.apply_corrections'),
      ('staff_finance', 'contributions.manage_receipts'),
      ('staff_finance', 'contributions.retry_crm_post'),

      ('staff_mobilizer', 'web_studio.edit'),
      ('staff_mobilizer', 'updates.review'),
      ('staff_mobilizer', 'contributions.view_detail'),
      ('staff_mobilizer', 'contributions.request_corrections'),
      ('staff_mobilizer', 'contributions.manage_table_preferences'),

      ('staff_development', 'web_studio.edit'),
      ('staff_development', 'updates.review'),
      ('staff_development', 'contributions.view_detail'),
      ('staff_development', 'contributions.request_corrections'),
      ('staff_development', 'contributions.manage_table_preferences'),
      ('staff_development', 'web_studio.publish'),

      ('staff_hr', 'web_studio.edit'),
      ('staff_hr', 'updates.review'),
      ('staff_hr', 'contributions.view_detail'),
      ('staff_hr', 'contributions.request_corrections'),
      ('staff_hr', 'contributions.manage_table_preferences'),

      ('staff_member_care', 'web_studio.edit'),
      ('staff_member_care', 'updates.review'),
      ('staff_member_care', 'contributions.view_detail'),
      ('staff_member_care', 'contributions.request_corrections'),
      ('staff_member_care', 'contributions.manage_table_preferences'),
      ('staff_member_care', 'care.access'),

      ('contribution_admin', 'contributions.view_detail'),
      ('contribution_admin', 'contributions.request_corrections'),
      ('contribution_admin', 'contributions.manage_table_preferences'),
      ('contribution_admin', 'contributions.apply_corrections'),
      ('contribution_admin', 'contributions.manage_receipts'),
      ('contribution_admin', 'contributions.retry_crm_post'),
      ('contribution_admin', 'contributions.approve_corrections'),
      ('contribution_admin', 'contributions.run_refunds'),
      ('contribution_admin', 'contributions.use_provider_actions'),
      ('contribution_admin', 'contributions.manage_settings'),
      ('contribution_admin', 'crm.gift_history.manage_view_defaults'),

      ('permissions_proposer', 'permissions.view'),
      ('permissions_proposer', 'permissions.propose_widening'),

      ('tenant_administration', 'people.manage_members'),
      ('tenant_administration', 'people.erase'),
      ('tenant_administration', 'sites.manage'),
      ('tenant_administration', 'payments.manage_account'),
      ('tenant_administration', 'web_studio.publish'),
      ('tenant_administration', 'safety.restrict_publication'),
      ('tenant_administration', 'imports.commit'),

      ('missionary_partners', 'partners.add')
  )
  SELECT COALESCE(
           pg_catalog.array_agg(DISTINCT bc.capability COLLATE "C" ORDER BY bc.capability COLLATE "C"),
           ARRAY[]::TEXT[]
         )
    FROM subject AS s
    JOIN subject_bundle AS sb ON sb.subject = s.key
    JOIN bundle_capability AS bc ON bc.bundle = sb.bundle;
$function$;

-- ============================================================================
-- 4. The launch commands' operator profile asks for the administrator flag
-- ============================================================================

CREATE OR REPLACE FUNCTION private.eve_launch_operator_profile(p_tenant_id uuid, p_operator uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_assignment UUID;
  v_profile UUID;
BEGIN
  IF p_tenant_id IS NULL OR p_operator IS NULL THEN
    RAISE EXCEPTION 'eve: the organization asked for must be the request''s own organization'
      USING ERRCODE = '42501';
  END IF;

  BEGIN
    v_assignment := authz.caller_assignment(p_tenant_id, 'staff');
  EXCEPTION WHEN invalid_text_representation THEN
    v_assignment := NULL;
  END;

  IF v_assignment IS NULL
     AND EXISTS (
       SELECT 1
         FROM authz.memberships AS m
         JOIN public.tenants AS t ON t.id = m.tenant_id AND t.status = 'active'
        WHERE m.user_id = p_operator
          AND m.tenant_id = p_tenant_id
          AND m.role = 'staff'
          AND m.is_active
          AND m.revoked_at IS NULL
     )
     AND NOT EXISTS (
       SELECT 1 FROM authz.caller_tenant_ids() AS live(id) WHERE live.id = p_tenant_id
     ) THEN
    RAISE EXCEPTION 'Staff verification required.' USING ERRCODE = '42501', HINT = 'SESSION_EXPIRED';
  END IF;

  IF v_assignment IS NULL
     OR NOT EXISTS (
       SELECT 1
         FROM authz.memberships AS m
        WHERE m.id = v_assignment
          AND m.user_id = p_operator
          AND m.role = 'staff'
          AND m.is_tenant_admin
          AND m.is_active
          AND m.revoked_at IS NULL
     ) THEN
    RAISE EXCEPTION 'eve: the request has no live staff assignment of the caller in its own organization that carries the administrator flag under a current session'
      USING ERRCODE = '42501';
  END IF;

  v_profile := private.caller_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  RETURN v_profile;
END;
$function$;

-- Release 10 sends admin for its emergency-off exemption. Only its checked
-- operator path passes super_admin to the retained M-6 service branch.
CREATE OR REPLACE FUNCTION public.set_eve_release_safety_control(p_tenant_id uuid, p_mode text, p_expected_state_version bigint, p_reason text, p_audit_id uuid, p_actor_id text, p_actor_profile_id uuid, p_actor_role text, p_initiator_type text, p_initiator_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF auth.role() <> 'service_role' THEN RAISE EXCEPTION 'eve_launch_service_role_required'; END IF;
  IF p_mode NOT IN ('disable', 'emergency_off')
    OR NOT public.is_eve_launch_safe_text(p_reason)
  THEN RAISE EXCEPTION 'invalid_eve_release_safety_control'; END IF;
  PERFORM public.assert_eve_launch_profile(p_tenant_id, p_actor_profile_id, p_actor_role);
  IF p_actor_role IS DISTINCT FROM 'super_admin' THEN
    RAISE EXCEPTION 'eve_launch_safety_permission_required' USING ERRCODE = '42501';
  END IF;
  RETURN private.eve_release_stop(
    p_tenant_id, p_mode, p_expected_state_version, p_reason, p_actor_id,
    p_actor_profile_id, p_actor_role, NULL
  );
END;
$function$;

-- ============================================================================
-- 5. The Eve read policies admit a verified operator on an aal2 session
-- ============================================================================

ALTER POLICY eve_admin_select ON public.eve_action_approvals
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_admin_memory_entries
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
    AND owner_profile_id IN (SELECT authz.caller_profile_ids())
  );

ALTER POLICY eve_admin_select ON public.eve_admin_memory_history
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
    AND owner_profile_id IN (SELECT authz.caller_profile_ids())
  );

ALTER POLICY eve_admin_select ON public.eve_admin_memory_settings
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
    AND owner_profile_id IN (SELECT authz.caller_profile_ids())
  );

ALTER POLICY eve_admin_select ON public.eve_ai_settings_grants
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_audit_events
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_budget_emergency_overrides
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_budget_usage_windows
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_engineering_findings
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_engineering_monitor_configs
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_engineering_monitor_runs
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_launch_manifests
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_launch_permission_grants
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_launch_records
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_launch_reviews
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_model_policies
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_notification_attempts
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_notification_channel_configs
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_notification_recipient_configs
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_notification_records
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_policy_decisions
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_replay_artifacts
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
    AND owner_profile_id IN (SELECT authz.caller_profile_ids())
  );

ALTER POLICY eve_admin_select ON public.eve_retention_holds
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_retention_lifecycle_events
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_run_summaries
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_session_ownership
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
    AND owner_profile_id IN (SELECT authz.caller_profile_ids())
  );

ALTER POLICY eve_admin_select ON public.eve_shared_context_claims
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_shared_context_conflicts
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

ALTER POLICY eve_admin_select ON public.eve_shared_context_resolutions
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
    AND (SELECT authz.caller_is_verified_operator())
  );

-- ============================================================================
-- 6. The 34 Eve commands and reads open with the operator's guard
-- ============================================================================

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.abandon_eve_replay_artifact(p_tenant_id uuid, p_artifact_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_actor UUID;
  v_category TEXT;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_actor := private.caller_profile_id();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  -- The row lock orders abandon with set_eve_retention_hold, which locks the
  -- artifact rows a hold would keep before it inserts the hold, with complete
  -- and with the retention run's claim.
  SELECT artifact.category INTO v_category
    FROM public.eve_replay_artifacts AS artifact
   WHERE artifact.id = p_artifact_id
     AND artifact.tenant_id = v_ctx.tenant_id
     AND artifact.owner_profile_id = v_actor
     AND artifact.status = 'upload_pending'
     AND artifact.expires_at > pg_catalog.clock_timestamp()
     FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_replay_artifact'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.eve_retention_holds AS hold
     WHERE hold.tenant_id = v_ctx.tenant_id
       AND hold.status = 'active'
       AND ((hold.scope_type = 'artifact' AND hold.target_id = p_artifact_id::TEXT)
         OR (hold.scope_type = 'category' AND hold.target_id = v_category))
  ) THEN
    RAISE EXCEPTION 'eve_replay_artifact_held';
  END IF;
  -- The row stays, due now: the next retention run removes the file the
  -- upload may have left and marks the row expired.
  UPDATE public.eve_replay_artifacts AS artifact
     SET expires_at = pg_catalog.now(), updated_at = pg_catalog.now()
   WHERE artifact.id = p_artifact_id
     AND artifact.tenant_id = v_ctx.tenant_id;
  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, actor_profile_id, action, target_type, target_id, detail
  ) VALUES (
    v_ctx.tenant_id, v_actor, 'artifact.abandoned', 'artifact', p_artifact_id::TEXT,
    pg_catalog.jsonb_build_object('category', v_category)
  );
  RETURN pg_catalog.jsonb_build_object('artifactId', p_artifact_id, 'abandoned', true);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.activate_eve_model_policy_for_session(p_tenant_id uuid, p_policy_id uuid, p_expected_active_policy_id uuid, p_audit_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_has_grant BOOLEAN;
  v_res JSONB;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  SELECT EXISTS (
    SELECT 1
      FROM public.eve_ai_settings_grants AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.profile_id = v_profile
       AND g.permission = 'ai.settings.manage'
       AND g.is_active
  ) INTO v_has_grant;

  IF NOT v_has_grant THEN
    RAISE EXCEPTION 'eve_model_policy_permission_required' USING ERRCODE = '42501';
  END IF;

  v_res := private.eve_model_policy_mutate(
    'activate',
    p_tenant_id,
    v_profile,
    'admin',
    pg_catalog.jsonb_build_object(
      'policy_id', p_policy_id,
      'expected_active_policy_id', p_expected_active_policy_id,
      'audit_id', COALESCE(p_audit_id, pg_catalog.gen_random_uuid())
    )
  );
  RETURN COALESCE((v_res ->> 'ok')::BOOLEAN, FALSE);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.append_eve_audit_event_for_session(p_tenant_id uuid, p_event jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_id UUID;
  v_governance JSONB;
  v_row public.eve_audit_events%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  IF p_event IS NULL OR pg_catalog.jsonb_typeof(p_event) <> 'object'
     OR COALESCE(pg_catalog.btrim(p_event ->> 'action'), '') = ''
     OR COALESCE(pg_catalog.btrim(p_event ->> 'policyId'), '') = ''
     OR COALESCE(pg_catalog.btrim(p_event ->> 'policyStatus'), '') = ''
     OR COALESCE(pg_catalog.btrim(p_event ->> 'result'), '') = ''
     OR COALESCE(pg_catalog.btrim(p_event ->> 'decisionSummary'), '') = '' THEN
    RAISE EXCEPTION 'invalid_eve_audit_event' USING ERRCODE = '22023';
  END IF;

  v_id := COALESCE(NULLIF(p_event ->> 'id', '')::UUID, pg_catalog.gen_random_uuid());
  v_governance := private.eve_governance_snapshot();

  INSERT INTO public.eve_audit_events (
    id, run_id, tenant_id, actor_id, actor_profile_id, actor_role,
    identity_mode, initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, tool_name,
    subagent_name, model_role, evidence_summary, change_summary,
    decision_summary, debug_metadata, redaction_version
  ) VALUES (
    v_id,
    NULLIF(p_event ->> 'runId', '')::UUID,
    p_tenant_id,
    v_ctx.actor_id::TEXT,
    v_profile,
    'admin',
    'admin',
    'authenticated_admin',
    v_ctx.actor_id::TEXT,
    p_event ->> 'policyId',
    p_event ->> 'policyStatus',
    COALESCE(
      NULLIF(p_event ->> 'governanceStateVersion', '')::BIGINT,
      NULLIF(v_governance ->> 'state_version', '')::BIGINT
    ),
    p_event ->> 'action',
    NULLIF(p_event ->> 'target', ''),
    p_event ->> 'result',
    NULLIF(p_event ->> 'toolName', ''),
    NULLIF(p_event ->> 'subagentName', ''),
    COALESCE(NULLIF(p_event ->> 'modelRole', ''), 'not_used'),
    COALESCE(p_event ->> 'evidenceSummary', '{}'),
    COALESCE(p_event ->> 'changeSummary', '{}'),
    p_event ->> 'decisionSummary',
    COALESCE(p_event -> 'debugMetadata', '{}'::JSONB),
    COALESCE(NULLIF(p_event ->> 'redactionVersion', ''), 'eve-audit-v1')
  )
  RETURNING * INTO v_row;

  RETURN pg_catalog.to_jsonb(v_row);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.append_eve_shared_context_claim_for_session(p_tenant_id uuid, p_claim jsonb, p_conflict jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_claim_id UUID;
  v_root TEXT;
  v_related UUID[];
  v_conflict_id UUID;
  v_conflict_claims UUID[];
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  v_claim_id := COALESCE(NULLIF(p_claim ->> 'id', '')::UUID, pg_catalog.gen_random_uuid());
  v_root := p_claim ->> 'root_session_id';
  v_related := ARRAY(
    SELECT pg_catalog.jsonb_array_elements_text(COALESCE(p_claim -> 'related_claim_ids', '[]'::JSONB))::UUID
  );

  IF NOT EXISTS (
    SELECT 1
      FROM public.eve_session_ownership AS o
     WHERE o.session_id = v_root
       AND o.tenant_id = p_tenant_id
       AND o.owner_profile_id = v_profile
  ) THEN
    RAISE EXCEPTION 'eve_shared_context_session_ownership_required' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(p_claim ->> 'relationship', 'independent') <> 'independent'
     AND EXISTS (
       SELECT 1
         FROM pg_catalog.unnest(v_related) AS rid
         LEFT JOIN public.eve_shared_context_claims AS r
           ON r.id = rid
          AND r.tenant_id = p_tenant_id
          AND r.root_session_id = v_root
          AND r.field_path = p_claim ->> 'field_path'
        WHERE r.id IS NULL
     ) THEN
    RAISE EXCEPTION 'invalid_eve_shared_context_relationship' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.eve_shared_context_claims (
    id, tenant_id, root_session_id, session_id, accountable_run_id,
    writer_subagent_id, schema_version, category, field_path, value,
    provenance, confidence_bps, risk, evidence, relationship,
    related_claim_ids, created_at
  ) VALUES (
    v_claim_id,
    p_tenant_id,
    v_root,
    p_claim ->> 'session_id',
    p_claim ->> 'accountable_run_id',
    p_claim ->> 'writer_subagent_id',
    COALESCE((p_claim ->> 'schema_version')::INTEGER, 1),
    p_claim ->> 'category',
    p_claim ->> 'field_path',
    p_claim -> 'value',
    p_claim -> 'provenance',
    (p_claim ->> 'confidence_bps')::INTEGER,
    p_claim ->> 'risk',
    COALESCE(p_claim -> 'evidence', '[]'::JSONB),
    COALESCE(p_claim ->> 'relationship', 'independent'),
    v_related,
    COALESCE(NULLIF(p_claim ->> 'created_at', '')::TIMESTAMPTZ, pg_catalog.now())
  );

  IF p_conflict IS NOT NULL THEN
    v_conflict_id := COALESCE(NULLIF(p_conflict ->> 'id', '')::UUID, pg_catalog.gen_random_uuid());
    v_conflict_claims := ARRAY(
      SELECT pg_catalog.jsonb_array_elements_text(p_conflict -> 'claim_ids')::UUID
    );

    IF p_conflict ->> 'root_session_id' <> v_root
       OR p_conflict ->> 'field_path' <> p_claim ->> 'field_path'
       OR NOT v_claim_id = ANY(v_conflict_claims)
       OR EXISTS (
         SELECT 1
           FROM pg_catalog.unnest(v_conflict_claims) AS cid
           LEFT JOIN public.eve_shared_context_claims AS r
             ON r.id = cid
            AND r.tenant_id = p_tenant_id
            AND r.root_session_id = v_root
            AND r.field_path = p_claim ->> 'field_path'
          WHERE r.id IS NULL
       ) THEN
      RAISE EXCEPTION 'invalid_eve_shared_context_conflict' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.eve_shared_context_conflicts (
      id, tenant_id, root_session_id, field_path, claim_ids, risk, created_at
    ) VALUES (
      v_conflict_id,
      p_tenant_id,
      v_root,
      p_conflict ->> 'field_path',
      v_conflict_claims,
      p_conflict ->> 'risk',
      COALESCE(NULLIF(p_conflict ->> 'created_at', '')::TIMESTAMPTZ, pg_catalog.now())
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'claim_id', v_claim_id,
    'conflict_id', v_conflict_id
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.apply_eve_budget_emergency_override(p_tenant_id uuid, p_override_id uuid, p_scope_type text, p_scope_id text, p_additional_requests bigint, p_additional_usd_micros bigint, p_additional_input_tokens bigint, p_additional_output_tokens bigint, p_expires_at timestamp with time zone, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_budget UUID;
  first_grant public.eve_budget_emergency_overrides%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.caller_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  IF p_override_id IS NULL THEN
    RAISE EXCEPTION 'invalid_eve_budget_emergency_override' USING ERRCODE = '22023';
  END IF;
  IF NOT private.eve_policy_permission_held(v_ctx.tenant_id, v_profile, 'budget.emergency_override') THEN
    RAISE EXCEPTION 'eve_budget_override_permission_required' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('eve_budget_emergency_override:' || p_override_id::TEXT, 0)
  );

  IF private.eve_budget_override_identity_used(p_override_id) THEN
    SELECT * INTO first_grant FROM public.eve_budget_emergency_overrides AS o
     WHERE o.id = p_override_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'eve_budget_override_identity_reused' USING ERRCODE = '23505';
    END IF;
    v_budget := private.eve_operational_budget_id(p_scope_type, p_scope_id);
  ELSE
    v_budget := private.eve_operational_budget_id(p_scope_type, p_scope_id);
    IF v_budget IS NULL THEN
      RAISE EXCEPTION 'missing_eve_operational_budget' USING ERRCODE = 'P0002';
    END IF;
    IF p_expires_at IS NULL
       OR p_expires_at <= pg_catalog.now() OR p_expires_at > pg_catalog.now() + INTERVAL '24 hours'
       OR p_additional_requests IS NULL OR p_additional_requests NOT BETWEEN 0 AND 1000
       OR p_additional_usd_micros IS NULL OR p_additional_usd_micros NOT BETWEEN 0 AND 100000000
       OR p_additional_input_tokens IS NULL OR p_additional_input_tokens NOT BETWEEN 0 AND 2000000
       OR p_additional_output_tokens IS NULL OR p_additional_output_tokens NOT BETWEEN 0 AND 2000000
       OR p_additional_requests + p_additional_usd_micros + p_additional_input_tokens + p_additional_output_tokens <= 0
       OR NOT public.is_eve_launch_safe_text(p_reason)
    THEN
      RAISE EXCEPTION 'invalid_eve_budget_emergency_override' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.eve_budget_emergency_overrides (
      id, tenant_id, budget_id, additional_requests, additional_usd_micros,
      additional_input_tokens, additional_output_tokens, reason, expires_at,
      created_by_profile_id
    ) VALUES (
      p_override_id, v_ctx.tenant_id, v_budget, p_additional_requests,
      p_additional_usd_micros, p_additional_input_tokens,
      p_additional_output_tokens, pg_catalog.btrim(p_reason), p_expires_at,
      v_profile
    )
    ON CONFLICT (id) DO NOTHING;
    IF FOUND THEN
      INSERT INTO public.eve_policy_decisions (
        tenant_id, actor_profile_id, action_id, target_key, trust_zone,
        write_class, decision, reason, budget_id
      ) VALUES (
        v_ctx.tenant_id, v_profile, 'budget.emergency_override',
        p_scope_type || ':' || p_scope_id, 'product_admin', 'operational',
        'override', 'permissioned_bounded_emergency_override', v_budget
      );
      INSERT INTO public.eve_audit_events (
        tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
        initiator_type, initiator_id, policy_id, policy_status, action, target,
        result, model_role, evidence_summary, change_summary, decision_summary,
        debug_metadata, redaction_version
      ) VALUES (
        v_ctx.tenant_id, v_ctx.actor_id::TEXT, v_profile, 'admin', 'admin',
        'authenticated_admin', v_ctx.actor_id::TEXT, 'eve-approval-budget',
        'override', 'budget.emergency_override',
        'budget:' || p_scope_type || ':' || p_scope_id, 'succeeded', 'not_used',
        pg_catalog.jsonb_build_object(
          'trustZone', 'product_admin', 'writeClass', 'operational',
          'reason', 'permissioned_bounded_emergency_override',
          'overrideId', p_override_id,
          'justification', pg_catalog.btrim(p_reason)
        )::TEXT,
        pg_catalog.jsonb_build_object('decision', 'override')::TEXT,
        'budget.emergency_override succeeded. Rationale: '
          || 'permissioned_bounded_emergency_override. Policy: '
          || 'eve-approval-budget (override).',
        pg_catalog.jsonb_build_object(
          'source', 'eve_approval_budget_rpc', 'trustZone', 'product_admin',
          'writeClass', 'operational'
        ),
        'eve-audit-v1'
      );
      RETURN pg_catalog.jsonb_build_object('overrideId', p_override_id);
    END IF;
    SELECT * INTO first_grant FROM public.eve_budget_emergency_overrides AS o
     WHERE o.id = p_override_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'eve_budget_override_identity_reused' USING ERRCODE = '23505';
    END IF;
  END IF;

  IF first_grant.tenant_id IS DISTINCT FROM v_ctx.tenant_id
     OR first_grant.created_by_profile_id IS DISTINCT FROM v_profile
     OR first_grant.budget_id IS DISTINCT FROM v_budget
     OR first_grant.additional_requests IS DISTINCT FROM p_additional_requests
     OR first_grant.additional_usd_micros IS DISTINCT FROM p_additional_usd_micros
     OR first_grant.additional_input_tokens IS DISTINCT FROM p_additional_input_tokens
     OR first_grant.additional_output_tokens IS DISTINCT FROM p_additional_output_tokens
     OR first_grant.expires_at IS DISTINCT FROM p_expires_at
     OR first_grant.reason IS DISTINCT FROM pg_catalog.btrim(p_reason)
  THEN
    RAISE EXCEPTION 'eve_budget_override_identity_reused' USING ERRCODE = '23505';
  END IF;
  RETURN pg_catalog.jsonb_build_object('overrideId', p_override_id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.apply_eve_model_budget_override_for_session(p_tenant_id uuid, p_override_id uuid, p_policy_id uuid, p_scope_type text, p_scope_id text, p_additional_usd_micros bigint, p_additional_input_tokens bigint, p_additional_output_tokens bigint, p_additional_requests bigint, p_expires_at timestamp with time zone, p_reason text, p_audit_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_has_grant BOOLEAN;
  v_res JSONB;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  SELECT EXISTS (
    SELECT 1
      FROM public.eve_ai_settings_grants AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.profile_id = v_profile
       AND g.permission = 'ai.settings.manage'
       AND g.is_active
  ) INTO v_has_grant;

  IF NOT v_has_grant THEN
    RAISE EXCEPTION 'eve_model_policy_permission_required' USING ERRCODE = '42501';
  END IF;

  v_res := private.eve_model_policy_mutate(
    'budget_override',
    p_tenant_id,
    v_profile,
    'admin',
    pg_catalog.jsonb_build_object(
      'override_id', p_override_id,
      'policy_id', p_policy_id,
      'scope_type', p_scope_type,
      'scope_id', p_scope_id,
      'additional_usd_micros', p_additional_usd_micros,
      'additional_input_tokens', p_additional_input_tokens,
      'additional_output_tokens', p_additional_output_tokens,
      'additional_requests', p_additional_requests,
      'expires_at', p_expires_at,
      'reason', p_reason,
      'audit_id', COALESCE(p_audit_id, pg_catalog.gen_random_uuid())
    )
  );
  RETURN NULLIF(v_res ->> 'id', '')::UUID;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.assert_eve_session_ownership_for_session(p_tenant_id uuid, p_session_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_session_id TEXT;
  v_existing public.eve_session_ownership%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_actor_profile_id(v_ctx.actor_id);

  v_session_id := pg_catalog.btrim(COALESCE(p_session_id, ''));
  SELECT * INTO v_existing
    FROM public.eve_session_ownership AS o
   WHERE o.session_id = v_session_id
     AND o.tenant_id = p_tenant_id
     AND o.owner_profile_id = v_profile
     AND o.identity_mode = 'admin'
     AND o.owner_actor_id = v_ctx.actor_id::TEXT;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'eve_session_ownership_denied' USING ERRCODE = '42501';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'session_id', v_existing.session_id,
    'tenant_id', v_existing.tenant_id,
    'owner_profile_id', v_existing.owner_profile_id
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.claim_eve_session_ownership_for_session(p_tenant_id uuid, p_session_id text, p_initiator_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_session_id TEXT;
  v_initiator_type TEXT;
  v_existing public.eve_session_ownership%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  v_session_id := pg_catalog.btrim(COALESCE(p_session_id, ''));
  IF v_session_id = '' OR pg_catalog.char_length(v_session_id) > 200 THEN
    RAISE EXCEPTION 'invalid_eve_session_id' USING ERRCODE = '22023';
  END IF;

  IF private.eve_session_is_owned_by_other(v_session_id, p_tenant_id) THEN
    RAISE EXCEPTION 'eve_session_ownership_denied' USING ERRCODE = '42501';
  END IF;

  v_initiator_type := COALESCE(NULLIF(pg_catalog.btrim(p_initiator_type), ''), 'authenticated_admin');

  INSERT INTO public.eve_session_ownership (
    session_id, tenant_id, owner_actor_id, owner_profile_id,
    identity_mode, actor_role, initiator_type, initiator_id
  ) VALUES (
    v_session_id, p_tenant_id, v_ctx.actor_id::TEXT, v_profile,
    'admin', 'admin', v_initiator_type, v_ctx.actor_id::TEXT
  )
  ON CONFLICT (session_id) DO NOTHING;

  SELECT * INTO v_existing
    FROM public.eve_session_ownership AS o
   WHERE o.session_id = v_session_id
     AND o.tenant_id = p_tenant_id;

  IF NOT FOUND
     OR v_existing.owner_profile_id IS DISTINCT FROM v_profile
     OR v_existing.identity_mode <> 'admin'
     OR v_existing.owner_actor_id <> v_ctx.actor_id::TEXT THEN
    RAISE EXCEPTION 'eve_session_ownership_denied' USING ERRCODE = '42501';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'session_id', v_existing.session_id,
    'tenant_id', v_existing.tenant_id,
    'owner_profile_id', v_existing.owner_profile_id
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.clear_eve_retention_hold(p_tenant_id uuid, p_hold_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_actor UUID;
  v_scope_type TEXT;
  v_target_id TEXT;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_actor := private.caller_profile_id();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR pg_catalog.btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'invalid_eve_retention_hold_reason' USING ERRCODE = '22023';
  END IF;
  SELECT hold.scope_type, hold.target_id
    INTO v_scope_type, v_target_id
    FROM public.eve_retention_holds AS hold
   WHERE hold.id = p_hold_id
     AND hold.tenant_id = v_ctx.tenant_id
     AND hold.status = 'active'
     FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_retention_hold'; END IF;
  UPDATE public.eve_retention_holds AS hold SET
      status = 'cleared', cleared_by_profile_id = v_actor,
      cleared_reason = pg_catalog.btrim(p_reason), cleared_at = pg_catalog.now(),
      updated_at = pg_catalog.now()
   WHERE hold.id = p_hold_id
     AND hold.tenant_id = v_ctx.tenant_id;
  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, actor_profile_id, action, target_type, target_id, detail
  ) VALUES (
    v_ctx.tenant_id, v_actor, 'hold.cleared', v_scope_type, v_target_id,
    pg_catalog.jsonb_build_object('holdId', p_hold_id)
  );
  RETURN pg_catalog.jsonb_build_object('holdId', p_hold_id, 'cleared', true);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.complete_eve_replay_artifact(p_tenant_id uuid, p_artifact_id uuid, p_content_type text, p_byte_size bigint, p_sha256 text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_actor UUID;
  v_kind TEXT;
  v_type TEXT;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_actor := private.caller_profile_id();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  IF p_content_type IS NULL OR p_byte_size IS NULL OR p_sha256 IS NULL THEN
    RAISE EXCEPTION 'invalid_eve_replay_artifact_upload' USING ERRCODE = '22023';
  END IF;
  -- A pending artifact whose expiry has come, an abandoned one among them, is
  -- the retention run's: it is not completed.
  SELECT artifact.artifact_kind INTO v_kind
    FROM public.eve_replay_artifacts AS artifact
   WHERE artifact.id = p_artifact_id
     AND artifact.tenant_id = v_ctx.tenant_id
     AND artifact.owner_profile_id = v_actor
     AND artifact.status = 'upload_pending'
     AND artifact.expires_at > pg_catalog.clock_timestamp()
     FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_replay_artifact'; END IF;
  v_type := CASE v_kind WHEN 'debug' THEN 'text/plain' ELSE 'application/json' END;
  IF p_content_type <> v_type THEN
    RAISE EXCEPTION 'invalid_eve_replay_artifact_upload' USING ERRCODE = '22023';
  END IF;
  UPDATE public.eve_replay_artifacts AS artifact SET
      content_type = p_content_type, byte_size = p_byte_size,
      sha256 = pg_catalog.lower(p_sha256), status = 'available',
      uploaded_at = pg_catalog.now(), updated_at = pg_catalog.now()
   WHERE artifact.id = p_artifact_id
     AND artifact.tenant_id = v_ctx.tenant_id;
  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, actor_profile_id, action, target_type, target_id, detail
  ) VALUES (
    v_ctx.tenant_id, v_actor, 'artifact.uploaded', 'artifact', p_artifact_id::TEXT,
    pg_catalog.jsonb_build_object('byteSize', p_byte_size, 'contentType', p_content_type)
  );
  RETURN pg_catalog.jsonb_build_object('artifactId', p_artifact_id, 'completed', true);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.consult_eve_policy_for_session(p_tenant_id uuid, p_action_id text, p_target_key text, p_approval_id uuid, p_decision_id uuid, p_audit_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  RETURN private.eve_consult_approval_budget_for_guard(
    p_tenant_id,
    v_profile,
    'admin',
    p_action_id,
    p_target_key,
    p_approval_id,
    COALESCE(p_decision_id, pg_catalog.gen_random_uuid()),
    COALESCE(p_audit_id, pg_catalog.gen_random_uuid())
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.consult_eve_runtime_budget_for_session(p_tenant_id uuid, p_action_id text, p_target_key text, p_decision_id uuid, p_audit_id uuid, p_session_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_ownership public.eve_session_ownership%ROWTYPE;
  v_entry JSONB;
  v_action JSONB;
  v_policy JSONB;
  v_budget JSONB;
  v_governance JSONB;
  v_usage public.eve_budget_usage_windows%ROWTYPE;
  v_budget_id UUID;
  v_window_seconds INTEGER;
  v_window_start TIMESTAMPTZ;
  v_add_req BIGINT;
  v_add_usd BIGINT;
  v_add_in BIGINT;
  v_add_out BIGINT;
  v_decision TEXT;
  v_reason TEXT;
  v_trust_zone TEXT;
  v_write_class TEXT;
  v_retry_after INTEGER;
  v_decision_id UUID;
  v_audit_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  IF p_action_id IS NULL OR p_action_id !~ '^[a-zA-Z0-9._-]{1,120}$' THEN
    RAISE EXCEPTION 'invalid_eve_policy_action_id' USING ERRCODE = '22023';
  END IF;
  IF p_target_key IS NULL OR p_target_key !~ '^[a-zA-Z0-9:_-]{1,120}$' THEN
    RAISE EXCEPTION 'invalid_eve_policy_target_key' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_ownership
    FROM public.eve_session_ownership AS o
   WHERE o.session_id = p_session_id
     AND o.tenant_id = p_tenant_id
     AND o.owner_profile_id = v_profile
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'eve_runtime_session_identity_mismatch' USING ERRCODE = '42501';
  END IF;

  v_entry := private.eve_action_policy_entry(p_action_id);
  IF v_entry IS NULL THEN
    v_decision := 'deny';
    v_reason := 'unknown_action';
  ELSE
    v_action := v_entry -> 'action';
    v_policy := v_entry -> 'approval_policy';
    v_budget := v_entry -> 'budget';
    v_trust_zone := v_action ->> 'trust_zone';
    v_write_class := v_action ->> 'write_class';
  END IF;

  v_governance := private.eve_lock_governance_snapshot();
  IF v_decision IS NULL AND (
    v_governance IS NULL
    OR NOT COALESCE((v_governance ->> 'release_enabled')::BOOLEAN, FALSE)
    OR COALESCE((v_governance ->> 'emergency_off')::BOOLEAN, TRUE)
    OR COALESCE(v_governance ->> 'policy_status', '') <> 'ready'
    OR COALESCE((v_governance -> 'kill_switch_state' ->> 'all_automation')::BOOLEAN, TRUE)
    OR COALESCE((v_governance -> 'kill_switch_state' ->> 'active_runs')::BOOLEAN, TRUE)
    OR COALESCE((v_governance -> 'kill_switch_state' ->> (v_action ->> 'governance_domain'))::BOOLEAN, TRUE)
  ) THEN
    v_decision := 'deny';
    v_reason := 'governance_blocked';
  END IF;

  IF v_decision IS NULL AND (
    v_policy IS NULL
    OR v_policy = 'null'::JSONB
    OR pg_catalog.jsonb_typeof(v_policy) <> 'object'
    OR v_write_class <> 'operational'
    OR COALESCE(v_policy ->> 'operational_mode', 'deny') = 'deny'
  ) THEN
    v_decision := 'deny';
    v_reason := 'policy_denied';
  END IF;

  IF v_decision IS NULL AND (
    COALESCE(v_policy ->> 'operational_mode', '') = 'require_approval'
    OR COALESCE((v_governance -> 'kill_switch_state' ->> 'force_approval')::BOOLEAN, TRUE)
  ) THEN
    v_decision := 'deny';
    v_reason := 'approval_required';
  END IF;

  IF v_decision IS NULL THEN
    IF v_budget IS NULL
       OR v_budget = 'null'::JSONB
       OR pg_catalog.jsonb_typeof(v_budget) <> 'object'
       OR NULLIF(v_budget ->> 'id', '') IS NULL THEN
      v_decision := 'pause';
      v_reason := 'budget_not_configured';
    ELSE
      v_budget_id := (v_budget ->> 'id')::UUID;
      v_window_seconds := (v_budget ->> 'window_seconds')::INTEGER;
      v_window_start := pg_catalog.to_timestamp(
        pg_catalog.floor(EXTRACT(EPOCH FROM pg_catalog.now()) / v_window_seconds) * v_window_seconds
      );
      INSERT INTO public.eve_budget_usage_windows (tenant_id, budget_id, window_started_at)
      VALUES (p_tenant_id, v_budget_id, v_window_start)
      ON CONFLICT (tenant_id, budget_id, window_started_at) DO NOTHING;

      SELECT * INTO v_usage
        FROM public.eve_budget_usage_windows AS u
       WHERE u.tenant_id = p_tenant_id
         AND u.budget_id = v_budget_id
         AND u.window_started_at = v_window_start
       FOR UPDATE;

      SELECT COALESCE(SUM(o.additional_requests), 0),
             COALESCE(SUM(o.additional_usd_micros), 0),
             COALESCE(SUM(o.additional_input_tokens), 0),
             COALESCE(SUM(o.additional_output_tokens), 0)
        INTO v_add_req, v_add_usd, v_add_in, v_add_out
        FROM public.eve_budget_emergency_overrides AS o
       WHERE o.budget_id = v_budget_id
         AND o.tenant_id = p_tenant_id
         AND o.expires_at > pg_catalog.now();

      IF v_usage.used_requests + (v_action ->> 'request_cost')::BIGINT > (v_budget ->> 'max_requests')::BIGINT + v_add_req
         OR v_usage.used_usd_micros + (v_action ->> 'usd_micros_cost')::BIGINT > (v_budget ->> 'max_usd_micros')::BIGINT + v_add_usd
         OR v_usage.used_input_tokens + (v_action ->> 'input_token_cost')::BIGINT > (v_budget ->> 'max_input_tokens')::BIGINT + v_add_in
         OR v_usage.used_output_tokens + (v_action ->> 'output_token_cost')::BIGINT > (v_budget ->> 'max_output_tokens')::BIGINT + v_add_out THEN
        v_decision := 'pause';
        v_reason := 'budget_exhausted';
        v_retry_after := GREATEST(
          1,
          pg_catalog.ceil(EXTRACT(EPOCH FROM (
            v_window_start + pg_catalog.make_interval(secs => v_window_seconds) - pg_catalog.clock_timestamp()
          )))
        )::INTEGER;
      ELSE
        v_decision := 'allow';
        v_reason := 'operational_policy_allowed';
        UPDATE public.eve_budget_usage_windows
           SET used_requests = used_requests + (v_action ->> 'request_cost')::BIGINT,
               used_usd_micros = used_usd_micros + (v_action ->> 'usd_micros_cost')::BIGINT,
               used_input_tokens = used_input_tokens + (v_action ->> 'input_token_cost')::BIGINT,
               used_output_tokens = used_output_tokens + (v_action ->> 'output_token_cost')::BIGINT,
               updated_at = pg_catalog.now()
         WHERE tenant_id = p_tenant_id
           AND id = v_usage.id;
      END IF;
    END IF;
  END IF;

  v_decision_id := COALESCE(p_decision_id, pg_catalog.gen_random_uuid());
  v_audit_id := COALESCE(p_audit_id, pg_catalog.gen_random_uuid());

  INSERT INTO public.eve_policy_decisions (
    id, tenant_id, actor_profile_id, actor_id, identity_mode, session_id,
    action_id, target_key, trust_zone, write_class, decision, reason, budget_id
  ) VALUES (
    v_decision_id, p_tenant_id, v_ownership.owner_profile_id, v_ownership.owner_actor_id,
    v_ownership.identity_mode, v_ownership.session_id, p_action_id, p_target_key,
    COALESCE(v_trust_zone, 'unclassified'), COALESCE(v_write_class, 'unclassified'),
    v_decision, v_reason, v_budget_id
  );

  INSERT INTO public.eve_audit_events (
    id, tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    v_audit_id, p_tenant_id, v_ownership.owner_actor_id, v_ownership.owner_profile_id,
    v_ownership.actor_role, v_ownership.identity_mode, v_ownership.initiator_type,
    v_ownership.initiator_id, 'eve-dynamic-workflow-v1', v_decision,
    NULLIF(v_governance ->> 'state_version', '')::BIGINT, 'dynamic_workflow.policy_consult',
    'policy_action:' || p_action_id,
    CASE WHEN v_decision = 'allow' THEN 'succeeded' ELSE 'blocked' END,
    'not_used',
    pg_catalog.jsonb_build_object(
      'trustZone', COALESCE(v_trust_zone, 'unclassified'),
      'writeClass', COALESCE(v_write_class, 'unclassified'),
      'reason', v_reason
    )::TEXT,
    pg_catalog.jsonb_build_object('decision', v_decision)::TEXT,
    pg_catalog.format('Dynamic workflow policy consultation returned %s (%s).', v_decision, v_reason),
    pg_catalog.jsonb_build_object(
      'source', 'eve_runtime_budget_session_guard',
      'sessionId', v_ownership.session_id,
      'governanceDomain', v_action ->> 'governance_domain'
    ),
    'eve-audit-v1'
  );

  RETURN pg_catalog.jsonb_build_object(
    'actionId', p_action_id,
    'trustZone', COALESCE(v_trust_zone, 'unclassified'),
    'writeClass', COALESCE(v_write_class, 'unclassified'),
    'decision', v_decision,
    'reason', v_reason
  ) || CASE
    WHEN v_retry_after IS NULL THEN '{}'::JSONB
    ELSE pg_catalog.jsonb_build_object('retryAfterSeconds', v_retry_after)
  END;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.create_eve_admin_memory_entry(p_tenant_id uuid, p_scope_type text, p_category text, p_title text, p_content text, p_source text, p_audit_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_new_id UUID;
  v_governance JSONB;
  v_auto_save BOOLEAN;
  v_title TEXT;
  v_content TEXT;
  v_audit_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  IF p_scope_type <> 'admin_private' THEN
    RAISE EXCEPTION 'eve_tenant_operational_memory_disabled' USING ERRCODE = '22023';
  END IF;
  IF p_category IS NULL OR p_category NOT IN ('preference', 'project_context', 'decision')
     OR p_source IS NULL OR p_source NOT IN ('manual', 'auto_save')
     OR p_title IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_title)) NOT BETWEEN 1 AND 120
     OR p_content IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_content)) NOT BETWEEN 1 AND 4000 THEN
    RAISE EXCEPTION 'invalid_eve_admin_memory' USING ERRCODE = '22023';
  END IF;

  v_title := pg_catalog.btrim(p_title);
  v_content := pg_catalog.btrim(p_content);
  v_audit_id := COALESCE(p_audit_id, pg_catalog.gen_random_uuid());
  v_governance := private.eve_governance_snapshot();

  IF private.eve_admin_memory_has_exclusion(p_title || E'\n' || p_content) THEN
    INSERT INTO public.eve_audit_events (
      id, tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
      initiator_type, initiator_id, policy_id, policy_status,
      governance_state_version, action, target, result, tool_name, model_role,
      evidence_summary, change_summary, decision_summary, debug_metadata,
      redaction_version
    ) VALUES (
      v_audit_id, p_tenant_id, v_ctx.actor_id::TEXT, v_profile, 'admin', 'admin',
      'authenticated_admin', v_ctx.actor_id::TEXT, 'eve-admin-memory', 'advisory_only',
      NULLIF(v_governance ->> 'state_version', '')::BIGINT, 'memory.excluded',
      'admin_memory:blocked', 'blocked', 'eve_admin_memory', 'not_used',
      pg_catalog.jsonb_build_object('candidateIncluded', FALSE, 'exclusionSource', 'database_guard')::TEXT,
      pg_catalog.jsonb_build_object('stored', FALSE)::TEXT,
      'memory.excluded blocked. Rationale: The database write-time exclusion boundary rejected sensitive data before persistence.',
      pg_catalog.jsonb_build_object('source', 'eve_admin_memory_guard'),
      'eve-audit-v1'
    );
    RETURN NULL;
  END IF;

  IF p_source = 'auto_save' THEN
    v_governance := private.eve_lock_governance_snapshot();
    IF v_governance IS NULL
       OR NOT COALESCE((v_governance ->> 'release_enabled')::BOOLEAN, FALSE)
       OR COALESCE((v_governance ->> 'emergency_off')::BOOLEAN, TRUE)
       OR COALESCE((v_governance -> 'kill_switch_state' ->> 'all_automation')::BOOLEAN, TRUE)
       OR COALESCE((v_governance -> 'kill_switch_state' ->> 'production_writes')::BOOLEAN, TRUE)
       OR COALESCE((v_governance -> 'kill_switch_state' ->> 'force_approval')::BOOLEAN, TRUE)
       OR COALESCE(v_governance ->> 'policy_status', '') <> 'ready' THEN
      RAISE EXCEPTION 'eve_admin_memory_auto_save_governance_blocked' USING ERRCODE = 'P0001';
    END IF;

    SELECT COALESCE((
      SELECT s.auto_save_enabled
        FROM public.eve_admin_memory_settings AS s
       WHERE s.tenant_id = p_tenant_id
         AND s.owner_profile_id = v_profile
         AND s.category = p_category
    ), TRUE) INTO v_auto_save;

    IF NOT v_auto_save THEN
      RAISE EXCEPTION 'eve_admin_memory_auto_save_disabled' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_new_id := pg_catalog.gen_random_uuid();

  INSERT INTO public.eve_admin_memory_entries (
    id, tenant_id, owner_profile_id, scope_type, category, title, content, source
  ) VALUES (
    v_new_id, p_tenant_id, v_profile, 'admin_private', p_category, v_title, v_content, p_source
  );

  INSERT INTO public.eve_admin_memory_history (
    entry_id, tenant_id, owner_profile_id, version, action, category,
    title, content, source, changed_by_profile_id
  ) VALUES (
    v_new_id, p_tenant_id, v_profile, 1, 'created', p_category,
    v_title, v_content, p_source, v_profile
  );

  INSERT INTO public.eve_audit_events (
    id, tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, tool_name, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    v_audit_id, p_tenant_id, v_ctx.actor_id::TEXT, v_profile, 'admin', 'admin',
    'authenticated_admin', v_ctx.actor_id::TEXT, 'eve-admin-memory', 'advisory_only',
    NULLIF(v_governance ->> 'state_version', '')::BIGINT, 'memory.create',
    'admin_memory:' || v_new_id::TEXT, 'succeeded', 'eve_admin_memory', 'not_used',
    pg_catalog.jsonb_build_object('category', p_category, 'source', p_source, 'scope', 'admin_private')::TEXT,
    pg_catalog.jsonb_build_object('created', TRUE, 'version', 1)::TEXT,
    'memory.create succeeded. Rationale: Allowed private admin memory passed the write-time exclusion boundary.',
    pg_catalog.jsonb_build_object('source', 'eve_admin_memory_guard'),
    'eve-audit-v1'
  );

  RETURN v_new_id;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.create_eve_launch_manifest(p_tenant_id uuid, p_manifest_id uuid, p_document jsonb, p_content_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_version BIGINT;
  v_status TEXT;
  v_check JSONB;
  v_evaluation JSONB;
  v_ready BOOLEAN;
  v_result TEXT;
  v_audit UUID;
  v_manifest public.eve_launch_manifests%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.caller_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  v_check := private.eve_launch_manifest_check(p_document, pg_catalog.now());
  IF p_manifest_id IS NULL OR (v_check ->> 'valid')::BOOLEAN IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid_eve_launch_manifest' USING ERRCODE = '22023';
  END IF;
  IF p_content_hash IS DISTINCT FROM v_check ->> 'contentHash' THEN
    RAISE EXCEPTION 'eve_launch_manifest_hash_mismatch' USING ERRCODE = '22023';
  END IF;
  v_evaluation := v_check -> 'evaluation';
  v_version := private.eve_governance_version();
  v_status := COALESCE(private.eve_governance_policy_status(), 'unavailable');
  v_ready := (v_evaluation ->> 'ready')::BOOLEAN;
  v_result := CASE WHEN v_ready THEN 'succeeded' ELSE 'blocked' END;

  INSERT INTO public.eve_audit_events (
    tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, tool_name, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    v_ctx.tenant_id, v_ctx.actor_id::TEXT, v_profile, 'admin',
    'admin', 'authenticated_admin', v_ctx.actor_id::TEXT, 'eve-final-launch-v1',
    v_status, v_version,
    'launch.manifest_created',
    'launch-target:' || (p_document -> 'target' ->> 'environment') || ':' ||
      (p_document -> 'target' ->> 'deploymentId'),
    v_result,
    'eve_launch_control', 'not_used',
    pg_catalog.jsonb_build_object(
      'blockers', v_evaluation -> 'blockers', 'contentHash', p_content_hash,
      'evidenceCount', v_evaluation -> 'evidenceCount',
      'ready', v_evaluation -> 'ready',
      'revision', p_document -> 'target' -> 'revision'
    )::TEXT,
    pg_catalog.jsonb_build_object('stateChanged', FALSE)::TEXT,
    'launch.manifest_created ' || v_result
      || '. Rationale: An authorized human performed an Eve launch review step. '
      || 'Policy: eve-final-launch-v1 (' || v_status || '). '
      || 'Risk: Production autonomy release boundary. '
      || 'Follow-up: Keep the release switch off or use the emergency control path.',
    '{}'::JSONB, 'eve-audit-v1'
  ) RETURNING id INTO v_audit;

  INSERT INTO public.eve_launch_manifests (
    id, tenant_id, status, content_hash, environment, revision, deployment_id,
    migration_version, governance_state_version, policy_version,
    model_policy_revision, eval_config_revision, generated_at, expires_at,
    document, evaluation, audit_id, created_by_profile_id,
    retention_expires_at
  ) VALUES (
    p_manifest_id, v_ctx.tenant_id,
    CASE WHEN v_ready THEN 'evidence_passed' ELSE 'not_ready' END,
    p_content_hash, p_document -> 'target' ->> 'environment',
    p_document -> 'target' ->> 'revision',
    p_document -> 'target' ->> 'deploymentId',
    p_document -> 'target' ->> 'migrationVersion',
    (p_document -> 'target' ->> 'governanceStateVersion')::NUMERIC::BIGINT,
    (p_document -> 'target' ->> 'policyVersion')::NUMERIC::BIGINT,
    p_document -> 'target' ->> 'modelPolicyRevision',
    p_document -> 'target' ->> 'evalConfigRevision',
    (p_document ->> 'generatedAt')::TIMESTAMPTZ,
    (p_document ->> 'expiresAt')::TIMESTAMPTZ,
    p_document, v_evaluation, v_audit, v_profile,
    pg_catalog.now() + INTERVAL '365 days'
  ) RETURNING * INTO v_manifest;

  RETURN pg_catalog.to_jsonb(v_manifest);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.create_eve_model_policy_draft_for_session(p_tenant_id uuid, p_policy jsonb, p_policy_hash text, p_audit_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_has_grant BOOLEAN;
  v_res JSONB;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  SELECT EXISTS (
    SELECT 1
      FROM public.eve_ai_settings_grants AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.profile_id = v_profile
       AND g.permission = 'ai.settings.manage'
       AND g.is_active
  ) INTO v_has_grant;

  IF NOT v_has_grant THEN
    RAISE EXCEPTION 'eve_model_policy_permission_required' USING ERRCODE = '42501';
  END IF;

  v_res := private.eve_model_policy_mutate(
    'draft',
    p_tenant_id,
    v_profile,
    'admin',
    pg_catalog.jsonb_build_object(
      'policy', p_policy,
      'policy_hash', p_policy_hash,
      'audit_id', COALESCE(p_audit_id, pg_catalog.gen_random_uuid())
    )
  );
  RETURN NULLIF(v_res ->> 'id', '')::UUID;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.decide_eve_policy_approval_for_session(p_tenant_id uuid, p_approval_id uuid, p_approved boolean, p_reason text, p_audit_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_approval public.eve_action_approvals%ROWTYPE;
  v_entry JSONB;
  v_action JSONB;
  v_governance JSONB;
  v_audit_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  IF NOT private.eve_policy_permission_held(p_tenant_id, v_profile, 'approval.policy.manage') THEN
    RAISE EXCEPTION 'eve_approval_manage_permission_required' USING ERRCODE = '42501';
  END IF;

  IF p_reason IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_reason)) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'invalid_eve_approval_reason' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_approval
    FROM public.eve_action_approvals AS a
   WHERE a.id = p_approval_id
     AND a.tenant_id = p_tenant_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing_eve_action_approval' USING ERRCODE = 'P0002';
  END IF;
  IF v_approval.status <> 'pending' OR v_approval.expires_at <= pg_catalog.now() THEN
    RAISE EXCEPTION 'stale_eve_action_approval' USING ERRCODE = '40001';
  END IF;

  UPDATE public.eve_action_approvals
     SET status = CASE WHEN p_approved THEN 'approved' ELSE 'denied' END,
         decided_by_profile_id = v_profile,
         decision_reason = pg_catalog.btrim(p_reason),
         updated_at = pg_catalog.now()
   WHERE id = p_approval_id;

  v_entry := private.eve_action_policy_entry(v_approval.action_id);
  v_action := COALESCE(v_entry -> 'action', '{}'::JSONB);
  v_audit_id := COALESCE(p_audit_id, pg_catalog.gen_random_uuid());
  v_governance := private.eve_governance_snapshot();

  INSERT INTO public.eve_audit_events (
    id, tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, tool_name, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    v_audit_id, p_tenant_id, v_ctx.actor_id::TEXT, v_profile, 'admin', 'admin',
    'authenticated_admin', v_ctx.actor_id::TEXT, 'eve-approval-budget-policy',
    CASE WHEN p_approved THEN 'approved' ELSE 'denied' END,
    NULLIF(v_governance ->> 'state_version', '')::BIGINT, 'approval.decision',
    'policy_action:' || v_approval.action_id,
    CASE WHEN p_approved THEN 'succeeded' ELSE 'blocked' END,
    'eve_approval_budget', 'not_used',
    pg_catalog.jsonb_build_object(
      'trustZone', v_approval.trust_zone,
      'writeClass', COALESCE(v_action ->> 'write_class', 'operational'),
      'reason', CASE WHEN p_approved THEN 'approval_granted' ELSE 'approval_denied' END
    )::TEXT,
    pg_catalog.jsonb_build_object('decision', CASE WHEN p_approved THEN 'allow' ELSE 'deny' END)::TEXT,
    CASE WHEN p_approved THEN 'approval.decision succeeded.' ELSE 'approval.decision blocked.' END,
    pg_catalog.jsonb_build_object('source', 'eve_approval_budget_guard'),
    'eve-audit-v1'
  );

  RETURN TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.delete_eve_admin_memory_entry(p_tenant_id uuid, p_entry_id uuid, p_expected_version bigint, p_audit_id uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_entry public.eve_admin_memory_entries%ROWTYPE;
  v_next_version BIGINT;
  v_governance JSONB;
  v_audit_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  SELECT * INTO v_entry
    FROM public.eve_admin_memory_entries AS e
   WHERE e.id = p_entry_id
     AND e.tenant_id = p_tenant_id
     AND e.owner_profile_id = v_profile
     AND e.scope_type = 'admin_private'
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing_eve_admin_memory' USING ERRCODE = 'P0002';
  END IF;
  IF v_entry.is_deleted THEN
    RAISE EXCEPTION 'deleted_eve_admin_memory' USING ERRCODE = 'P0001';
  END IF;
  IF p_expected_version IS NULL OR v_entry.version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'stale_eve_admin_memory' USING ERRCODE = '40001';
  END IF;

  v_next_version := v_entry.version + 1;
  v_audit_id := COALESCE(p_audit_id, pg_catalog.gen_random_uuid());
  v_governance := private.eve_governance_snapshot();

  UPDATE public.eve_admin_memory_entries
     SET version = v_next_version,
         is_deleted = TRUE,
         deleted_at = pg_catalog.now(),
         updated_at = pg_catalog.now()
   WHERE id = p_entry_id;

  INSERT INTO public.eve_admin_memory_history (
    entry_id, tenant_id, owner_profile_id, version, action, category,
    title, content, source, changed_by_profile_id
  ) VALUES (
    p_entry_id, p_tenant_id, v_profile, v_next_version, 'deleted',
    v_entry.category, v_entry.title, v_entry.content, 'manual', v_profile
  );

  INSERT INTO public.eve_audit_events (
    id, tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, tool_name, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    v_audit_id, p_tenant_id, v_ctx.actor_id::TEXT, v_profile, 'admin', 'admin',
    'authenticated_admin', v_ctx.actor_id::TEXT, 'eve-admin-memory', 'advisory_only',
    NULLIF(v_governance ->> 'state_version', '')::BIGINT, 'memory.delete',
    'admin_memory:' || p_entry_id::TEXT, 'succeeded', 'eve_admin_memory', 'not_used',
    pg_catalog.jsonb_build_object('category', v_entry.category, 'scope', 'admin_private')::TEXT,
    pg_catalog.jsonb_build_object('deleted', TRUE, 'version', v_next_version)::TEXT,
    'memory.delete succeeded. Rationale: The owning admin deliberately deleted the current memory entry.',
    pg_catalog.jsonb_build_object('source', 'eve_admin_memory_guard'),
    'eve-audit-v1'
  );

  RETURN v_next_version;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.engage_eve_emergency_off(p_tenant_id uuid, p_expected_state_version bigint, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.caller_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  RETURN private.eve_release_stop(
    v_ctx.tenant_id, 'emergency_off', p_expected_state_version, p_reason,
    v_ctx.actor_id::TEXT, v_profile, 'admin', NULL
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.evaluate_eve_model_policy_draft_for_session(p_tenant_id uuid, p_policy_id uuid, p_policy_hash text, p_eval_status text, p_eval_summary jsonb, p_audit_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_has_grant BOOLEAN;
  v_res JSONB;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  SELECT EXISTS (
    SELECT 1
      FROM public.eve_ai_settings_grants AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.profile_id = v_profile
       AND g.permission = 'ai.settings.manage'
       AND g.is_active
  ) INTO v_has_grant;

  IF NOT v_has_grant THEN
    RAISE EXCEPTION 'eve_model_policy_permission_required' USING ERRCODE = '42501';
  END IF;

  v_res := private.eve_model_policy_mutate(
    'evaluate',
    p_tenant_id,
    v_profile,
    'admin',
    pg_catalog.jsonb_build_object(
      'policy_id', p_policy_id,
      'policy_hash', p_policy_hash,
      'eval_status', p_eval_status,
      'eval_summary', p_eval_summary,
      'audit_id', COALESCE(p_audit_id, pg_catalog.gen_random_uuid())
    )
  );
  RETURN COALESCE((v_res ->> 'ok')::BOOLEAN, FALSE);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.prepare_eve_replay_artifact(p_tenant_id uuid, p_run_id uuid, p_artifact_kind text, p_redacted_summary text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_actor UUID;
  v_days INTEGER;
  v_metadata_only BOOLEAN;
  v_id UUID;
  v_path TEXT;
  v_expires_at TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_actor := private.caller_profile_id();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  IF p_artifact_kind IS NULL OR p_artifact_kind NOT IN ('replay', 'debug') THEN
    RAISE EXCEPTION 'invalid_eve_replay_artifact_kind' USING ERRCODE = '22023';
  END IF;
  IF p_run_id IS NOT NULL THEN
    PERFORM 1 FROM public.eve_run_summaries AS run_summary
     WHERE run_summary.id = p_run_id
       AND run_summary.tenant_id = v_ctx.tenant_id
       AND run_summary.initiated_by_profile_id = v_actor
       FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'eve_replay_run_owner_mismatch'; END IF;
  END IF;
  SELECT c.retention_days, c.metadata_only
    INTO STRICT v_days, v_metadata_only
    FROM private.eve_retention_category('replay_artifact') AS c;
  IF v_metadata_only THEN
    RAISE EXCEPTION 'eve_retention_metadata_only_category_mismatch';
  END IF;
  v_id := pg_catalog.gen_random_uuid();
  v_path := v_ctx.tenant_id::TEXT || '/' || v_actor::TEXT || '/' || v_id::TEXT
    || CASE WHEN p_artifact_kind = 'debug' THEN '.txt' ELSE '.json' END;
  v_expires_at := pg_catalog.now() + pg_catalog.make_interval(days => v_days);
  INSERT INTO public.eve_replay_artifacts (
    id, tenant_id, owner_profile_id, run_id, category, artifact_kind,
    storage_path, redacted_summary, expires_at
  ) VALUES (
    v_id, v_ctx.tenant_id, v_actor, p_run_id, 'replay_artifact',
    p_artifact_kind, v_path, p_redacted_summary, v_expires_at
  );
  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, actor_profile_id, action, target_type, target_id, detail
  ) VALUES (
    v_ctx.tenant_id, v_actor, 'artifact.registered', 'artifact', v_id::TEXT,
    pg_catalog.jsonb_build_object('category', 'replay_artifact', 'expiresAt', v_expires_at)
  );
  RETURN pg_catalog.jsonb_build_object(
    'artifactId', v_id,
    'storagePath', v_path,
    'expiresAt', v_expires_at
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_eve_approval_policy_catalog_for_session(p_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  RETURN private.eve_approval_policy_catalog();
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_eve_governance_snapshot_for_session(p_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  RETURN private.eve_governance_snapshot();
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_eve_model_policy_by_id(p_tenant_id uuid, p_policy_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  RETURN private.eve_model_policy_by_id(p_policy_id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_eve_model_policy_catalog(p_tenant_id uuid, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  RETURN private.eve_model_policy_catalog(p_limit);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_eve_retention_categories_for_session(p_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  RETURN private.eve_retention_categories_catalog();
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.record_eve_governance_decision_for_session(p_tenant_id uuid, p_record jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  INSERT INTO public.eve_run_summaries (
    id, action, target, governance_decision, decision_reason, status,
    state_version, initiated_by_profile_id, accountable_trigger, summary,
    updated_at, tenant_id
  )
  VALUES (
    (p_record ->> 'id')::UUID,
    p_record ->> 'action',
    NULLIF(p_record ->> 'target', ''),
    p_record ->> 'decision',
    p_record ->> 'reason',
    p_record ->> 'status',
    NULLIF(p_record ->> 'stateVersion', '')::BIGINT,
    v_profile,
    NULLIF(p_record ->> 'accountableTrigger', ''),
    COALESCE(p_record -> 'summary', '{}'::JSONB),
    pg_catalog.now(),
    p_tenant_id
  )
  ON CONFLICT (id) DO UPDATE SET
    action = EXCLUDED.action,
    target = EXCLUDED.target,
    governance_decision = EXCLUDED.governance_decision,
    decision_reason = EXCLUDED.decision_reason,
    status = EXCLUDED.status,
    state_version = EXCLUDED.state_version,
    accountable_trigger = EXCLUDED.accountable_trigger,
    summary = EXCLUDED.summary,
    updated_at = EXCLUDED.updated_at;

  RETURN TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.request_eve_policy_approval_for_session(p_tenant_id uuid, p_action_id text, p_target_key text, p_audit_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_entry JSONB;
  v_action JSONB;
  v_approval_id UUID;
  v_level TEXT;
  v_governance JSONB;
  v_audit_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  IF p_target_key IS NULL OR p_target_key !~ '^[a-zA-Z0-9:_-]{1,120}$' THEN
    RAISE EXCEPTION 'invalid_eve_policy_target_key' USING ERRCODE = '22023';
  END IF;

  v_entry := private.eve_action_policy_entry(p_action_id);
  IF v_entry IS NULL THEN
    RAISE EXCEPTION 'invalid_eve_policy_action_id' USING ERRCODE = '22023';
  END IF;

  v_action := v_entry -> 'action';
  v_level := CASE WHEN (v_action ->> 'write_class') = 'business_data' THEN 'strict' ELSE 'zone' END;
  v_approval_id := pg_catalog.gen_random_uuid();
  v_audit_id := COALESCE(p_audit_id, pg_catalog.gen_random_uuid());
  v_governance := private.eve_governance_snapshot();

  INSERT INTO public.eve_action_approvals (
    id, tenant_id, action_id, target_key, trust_zone, approval_level, requested_by_profile_id
  ) VALUES (
    v_approval_id, p_tenant_id, p_action_id, p_target_key,
    v_action ->> 'trust_zone', v_level, v_profile
  );

  INSERT INTO public.eve_audit_events (
    id, tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, tool_name, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    v_audit_id, p_tenant_id, v_ctx.actor_id::TEXT, v_profile, 'admin', 'admin',
    'authenticated_admin', v_ctx.actor_id::TEXT, 'eve-approval-budget-policy', 'started',
    NULLIF(v_governance ->> 'state_version', '')::BIGINT, 'approval.request',
    'policy_action:' || p_action_id, 'started', 'eve_approval_budget', 'not_used',
    pg_catalog.jsonb_build_object(
      'trustZone', v_action ->> 'trust_zone',
      'writeClass', v_action ->> 'write_class',
      'reason', 'approval_requested'
    )::TEXT,
    pg_catalog.jsonb_build_object('decision', 'deny')::TEXT,
    'approval.request started. Rationale: approval_requested.',
    pg_catalog.jsonb_build_object('source', 'eve_approval_budget_guard'),
    'eve-audit-v1'
  );

  RETURN v_approval_id;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.resolve_eve_shared_context_conflict_for_session(p_tenant_id uuid, p_resolution jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_conflict_id UUID;
  v_resolution_id UUID;
  v_selected UUID[];
  v_conflict_claims UUID[];
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  v_conflict_id := (p_resolution ->> 'conflict_id')::UUID;
  v_resolution_id := COALESCE(NULLIF(p_resolution ->> 'id', '')::UUID, pg_catalog.gen_random_uuid());
  v_selected := ARRAY(
    SELECT pg_catalog.jsonb_array_elements_text(p_resolution -> 'selected_claim_ids')::UUID
  );

  SELECT c.claim_ids INTO v_conflict_claims
    FROM public.eve_shared_context_conflicts AS c
   WHERE c.id = v_conflict_id
     AND c.tenant_id = p_tenant_id
   FOR UPDATE;

  IF v_conflict_claims IS NULL OR NOT v_selected <@ v_conflict_claims THEN
    RAISE EXCEPTION 'invalid_eve_shared_context_resolution' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.eve_shared_context_resolutions (
    id, tenant_id, conflict_id, resolver_actor_id, policy_id,
    selected_claim_ids, evidence, outcome, created_at
  ) VALUES (
    v_resolution_id,
    p_tenant_id,
    v_conflict_id,
    v_profile::TEXT,
    p_resolution ->> 'policy_id',
    v_selected,
    COALESCE(p_resolution -> 'evidence', '[]'::JSONB),
    p_resolution ->> 'outcome',
    COALESCE(NULLIF(p_resolution ->> 'created_at', '')::TIMESTAMPTZ, pg_catalog.now())
  );

  RETURN pg_catalog.jsonb_build_object('resolution_id', v_resolution_id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.rollback_eve_model_policy_for_session(p_tenant_id uuid, p_expected_active_policy_id uuid, p_audit_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_has_grant BOOLEAN;
  v_res JSONB;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  SELECT EXISTS (
    SELECT 1
      FROM public.eve_ai_settings_grants AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.profile_id = v_profile
       AND g.permission = 'ai.settings.manage'
       AND g.is_active
  ) INTO v_has_grant;

  IF NOT v_has_grant THEN
    RAISE EXCEPTION 'eve_model_policy_permission_required' USING ERRCODE = '42501';
  END IF;

  v_res := private.eve_model_policy_mutate(
    'rollback',
    p_tenant_id,
    v_profile,
    'admin',
    pg_catalog.jsonb_build_object(
      'expected_active_policy_id', p_expected_active_policy_id,
      'audit_id', COALESCE(p_audit_id, pg_catalog.gen_random_uuid())
    )
  );
  RETURN COALESCE((v_res ->> 'ok')::BOOLEAN, FALSE);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.set_eve_admin_memory_auto_save_setting(p_tenant_id uuid, p_category text, p_enabled boolean, p_audit_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_governance JSONB;
  v_audit_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  IF p_category IS NULL OR p_category NOT IN ('preference', 'project_context', 'decision')
     OR p_enabled IS NULL THEN
    RAISE EXCEPTION 'invalid_eve_admin_memory_setting' USING ERRCODE = '22023';
  END IF;

  v_audit_id := COALESCE(p_audit_id, pg_catalog.gen_random_uuid());
  v_governance := private.eve_governance_snapshot();

  INSERT INTO public.eve_admin_memory_settings (
    tenant_id, owner_profile_id, category, auto_save_enabled, updated_by_profile_id
  ) VALUES (
    p_tenant_id, v_profile, p_category, p_enabled, v_profile
  ) ON CONFLICT (tenant_id, owner_profile_id, category) DO UPDATE SET
    auto_save_enabled = EXCLUDED.auto_save_enabled,
    updated_by_profile_id = EXCLUDED.updated_by_profile_id,
    updated_at = pg_catalog.now();

  INSERT INTO public.eve_audit_events (
    id, tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, tool_name, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    v_audit_id, p_tenant_id, v_ctx.actor_id::TEXT, v_profile, 'admin', 'admin',
    'authenticated_admin', v_ctx.actor_id::TEXT, 'eve-admin-memory', 'advisory_only',
    NULLIF(v_governance ->> 'state_version', '')::BIGINT, 'memory.auto_save_setting',
    'admin_memory_category:' || p_category, 'succeeded', 'eve_admin_memory', 'not_used',
    pg_catalog.jsonb_build_object('category', p_category, 'scope', 'admin_private')::TEXT,
    pg_catalog.jsonb_build_object('autoSaveEnabled', p_enabled)::TEXT,
    'memory.auto_save_setting succeeded. Rationale: The owning admin deliberately changed category auto-save behavior.',
    pg_catalog.jsonb_build_object('source', 'eve_admin_memory_guard'),
    'eve-audit-v1'
  );

  RETURN TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.set_eve_notification_channel(p_tenant_id uuid, p_channel text, p_enabled boolean, p_paused boolean, p_minimum_severity text, p_rich_detail_enabled boolean, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_version BIGINT;
  v_change TEXT;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  IF NOT private.is_platform_operator(v_ctx.actor_id)
     OR COALESCE(tenant_guard.request_claims() ->> 'aal', '') <> 'aal2' THEN
    RAISE EXCEPTION 'eve_notification_operator_required' USING ERRCODE = '42501';
  END IF;
  v_profile := private.caller_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  IF p_channel IS NULL OR p_channel NOT IN ('email', 'discord') THEN
    RAISE EXCEPTION 'invalid_eve_notification_channel' USING ERRCODE = '22023';
  END IF;
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'invalid_eve_notification_request' USING ERRCODE = '22023';
  END IF;
  v_version := private.eve_governance_version();
  IF v_version IS NULL THEN
    RAISE EXCEPTION 'eve_governance_state_unavailable' USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.eve_notification_channel_configs (
    tenant_id, channel, enabled, paused, minimum_severity, rich_detail_enabled,
    destination_key, dedupe_window_seconds, max_attempts, retry_base_seconds,
    policy_version
  ) VALUES
    (v_ctx.tenant_id, 'email', false, true, 'medium', false,
     'platform-owners', 21600, 3, 60, v_version),
    (v_ctx.tenant_id, 'discord', false, true, 'high', false,
     'discord:ops-primary', 3600, 3, 60, v_version)
  ON CONFLICT (tenant_id, channel) DO NOTHING;

  UPDATE public.eve_notification_channel_configs AS c
     SET enabled = COALESCE(p_enabled, c.enabled),
         paused = COALESCE(p_paused, c.paused),
         minimum_severity = COALESCE(p_minimum_severity, c.minimum_severity),
         rich_detail_enabled = COALESCE(p_rich_detail_enabled, c.rich_detail_enabled),
         policy_version = v_version,
         updated_at = pg_catalog.now()
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.channel = p_channel;

  v_change := '{"kind":"channel","channel":' || pg_catalog.to_json(p_channel)::TEXT
    || CASE WHEN p_enabled IS NULL THEN '' ELSE ',"enabled":' || p_enabled::TEXT END
    || CASE WHEN p_paused IS NULL THEN '' ELSE ',"paused":' || p_paused::TEXT END
    || CASE WHEN p_minimum_severity IS NULL THEN ''
            ELSE ',"minimumSeverity":' || pg_catalog.to_json(p_minimum_severity)::TEXT END
    || CASE WHEN p_rich_detail_enabled IS NULL THEN ''
            ELSE ',"richDetailEnabled":' || p_rich_detail_enabled::TEXT END
    || '}';

  INSERT INTO public.eve_audit_events (
    tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, tool_name, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    v_ctx.tenant_id, v_ctx.actor_id::TEXT, v_profile, 'super_admin', 'admin',
    'authenticated_admin', v_ctx.actor_id::TEXT,
    'eve-email-discord-notifications-v1', 'updated', v_version,
    'notification.configuration_updated', 'notification:' || p_channel,
    'succeeded', 'eve_notification_configuration', 'not_used',
    '{"requestId":"' || p_request_id::TEXT || '"}', v_change,
    'notification.configuration_updated succeeded. Rationale: A platform owner '
      || 'changed an app-owned notification setting.. Policy: '
      || 'eve-email-discord-notifications-v1 (updated). Risk: External operator '
      || 'delivery configuration. Follow-up: Pause or disable the channel in '
      || 'Mission Control..',
    '{}'::JSONB, 'eve-audit-v1'
  );

  RETURN pg_catalog.jsonb_build_object('channel', p_channel, 'updated', true);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.set_eve_notification_recipient(p_tenant_id uuid, p_profile_id uuid, p_enabled boolean, p_opted_out boolean, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_version BIGINT;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  IF NOT private.is_platform_operator(v_ctx.actor_id)
     OR COALESCE(tenant_guard.request_claims() ->> 'aal', '') <> 'aal2' THEN
    RAISE EXCEPTION 'eve_notification_operator_required' USING ERRCODE = '42501';
  END IF;
  v_profile := private.caller_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  IF p_profile_id IS NULL OR p_enabled IS NULL OR p_opted_out IS NULL
     OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'invalid_eve_notification_recipient' USING ERRCODE = '22023';
  END IF;
  IF NOT private.eve_notification_recipient_eligible(v_ctx.tenant_id, p_profile_id) THEN
    RAISE EXCEPTION 'missing_eve_notification_recipient' USING ERRCODE = 'P0002';
  END IF;
  v_version := private.eve_governance_version();
  IF v_version IS NULL THEN
    RAISE EXCEPTION 'eve_governance_state_unavailable' USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.eve_notification_recipient_configs AS r (
    tenant_id, profile_id, enabled, opted_out
  ) VALUES (
    v_ctx.tenant_id, p_profile_id, p_enabled, p_opted_out
  )
  ON CONFLICT (tenant_id, profile_id) DO UPDATE
     SET enabled = EXCLUDED.enabled,
         opted_out = EXCLUDED.opted_out,
         updated_at = pg_catalog.now();

  INSERT INTO public.eve_audit_events (
    tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, tool_name, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    v_ctx.tenant_id, v_ctx.actor_id::TEXT, v_profile, 'super_admin', 'admin',
    'authenticated_admin', v_ctx.actor_id::TEXT,
    'eve-email-discord-notifications-v1', 'updated', v_version,
    'notification.configuration_updated',
    'notification-recipient:' || p_profile_id::TEXT,
    'succeeded', 'eve_notification_configuration', 'not_used',
    '{"requestId":"' || p_request_id::TEXT || '"}',
    '{"kind":"recipient","profileId":"' || p_profile_id::TEXT
      || '","enabled":' || p_enabled::TEXT
      || ',"optedOut":' || p_opted_out::TEXT || '}',
    'notification.configuration_updated succeeded. Rationale: A platform owner '
      || 'changed an app-owned notification setting.. Policy: '
      || 'eve-email-discord-notifications-v1 (updated). Risk: External operator '
      || 'delivery configuration. Follow-up: Pause or disable the channel in '
      || 'Mission Control..',
    '{}'::JSONB, 'eve-audit-v1'
  );

  RETURN pg_catalog.jsonb_build_object(
    'profileId', p_profile_id,
    'enabled', p_enabled,
    'optedOut', p_opted_out
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.set_eve_retention_hold(p_tenant_id uuid, p_hold_type text, p_scope_type text, p_target_id text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_actor UUID;
  v_hold_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_actor := private.caller_profile_id();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  v_hold_id := pg_catalog.gen_random_uuid();
  -- Row locks cannot serialize a category hold with every record expiry snapshot.
  IF p_scope_type IN ('category', 'audit_event', 'run_summary') THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('eve_retention:record_hold_expiry', 0)
    );
  END IF;
  IF p_scope_type = 'artifact' THEN
    PERFORM 1 FROM public.eve_replay_artifacts AS artifact
     WHERE artifact.id::TEXT = p_target_id
       AND artifact.tenant_id = v_ctx.tenant_id
       FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_replay_artifact'; END IF;
    IF EXISTS (
      SELECT 1 FROM public.eve_replay_artifacts AS artifact
       WHERE artifact.id::TEXT = p_target_id
         AND artifact.tenant_id = v_ctx.tenant_id
         AND artifact.deletion_started_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'eve_replay_artifact_deletion_in_progress';
    END IF;
  ELSIF p_scope_type = 'category' THEN
    PERFORM 1 FROM private.eve_retention_category(p_target_id);
    IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_retention_category'; END IF;
    PERFORM 1 FROM public.eve_replay_artifacts AS artifact
     WHERE artifact.tenant_id = v_ctx.tenant_id
       AND artifact.category = p_target_id
       AND artifact.status <> 'expired'
     ORDER BY artifact.id
       FOR UPDATE;
    IF EXISTS (
      SELECT 1 FROM public.eve_replay_artifacts AS artifact
       WHERE artifact.tenant_id = v_ctx.tenant_id
         AND artifact.category = p_target_id
         AND artifact.deletion_started_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'eve_replay_artifact_deletion_in_progress';
    END IF;
  ELSIF p_scope_type = 'audit_event' THEN
    PERFORM 1 FROM public.eve_audit_events AS audit_event
     WHERE audit_event.id::TEXT = p_target_id
       AND audit_event.tenant_id = v_ctx.tenant_id
       FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_audit_event'; END IF;
  ELSIF p_scope_type = 'run_summary' THEN
    PERFORM 1 FROM public.eve_run_summaries AS run_summary
     WHERE run_summary.id::TEXT = p_target_id
       AND run_summary.tenant_id = v_ctx.tenant_id
       FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_run_summary'; END IF;
  END IF;
  INSERT INTO public.eve_retention_holds (
    id, tenant_id, hold_type, scope_type, target_id, reason, set_by_profile_id
  ) VALUES (
    v_hold_id, v_ctx.tenant_id, p_hold_type, p_scope_type, p_target_id,
    pg_catalog.btrim(p_reason), v_actor
  );
  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, actor_profile_id, action, target_type, target_id, detail
  ) VALUES (
    v_ctx.tenant_id, v_actor, 'hold.set', p_scope_type, p_target_id,
    pg_catalog.jsonb_build_object('holdId', v_hold_id, 'holdType', p_hold_type)
  );
  RETURN pg_catalog.jsonb_build_object('holdId', v_hold_id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.update_eve_admin_memory_entry(p_tenant_id uuid, p_entry_id uuid, p_expected_version bigint, p_category text, p_title text, p_content text, p_audit_id uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_entry public.eve_admin_memory_entries%ROWTYPE;
  v_next_version BIGINT;
  v_governance JSONB;
  v_title TEXT;
  v_content TEXT;
  v_audit_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  SELECT * INTO v_entry
    FROM public.eve_admin_memory_entries AS e
   WHERE e.id = p_entry_id
     AND e.tenant_id = p_tenant_id
     AND e.owner_profile_id = v_profile
     AND e.scope_type = 'admin_private'
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing_eve_admin_memory' USING ERRCODE = 'P0002';
  END IF;
  IF v_entry.is_deleted THEN
    RAISE EXCEPTION 'deleted_eve_admin_memory' USING ERRCODE = 'P0001';
  END IF;
  IF p_expected_version IS NULL OR v_entry.version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'stale_eve_admin_memory' USING ERRCODE = '40001';
  END IF;
  IF p_category IS NULL OR p_category NOT IN ('preference', 'project_context', 'decision')
     OR p_title IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_title)) NOT BETWEEN 1 AND 120
     OR p_content IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_content)) NOT BETWEEN 1 AND 4000 THEN
    RAISE EXCEPTION 'invalid_eve_admin_memory' USING ERRCODE = '22023';
  END IF;

  v_title := pg_catalog.btrim(p_title);
  v_content := pg_catalog.btrim(p_content);
  v_audit_id := COALESCE(p_audit_id, pg_catalog.gen_random_uuid());
  v_governance := private.eve_governance_snapshot();

  IF private.eve_admin_memory_has_exclusion(p_title || E'\n' || p_content) THEN
    INSERT INTO public.eve_audit_events (
      id, tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
      initiator_type, initiator_id, policy_id, policy_status,
      governance_state_version, action, target, result, tool_name, model_role,
      evidence_summary, change_summary, decision_summary, debug_metadata,
      redaction_version
    ) VALUES (
      v_audit_id, p_tenant_id, v_ctx.actor_id::TEXT, v_profile, 'admin', 'admin',
      'authenticated_admin', v_ctx.actor_id::TEXT, 'eve-admin-memory', 'advisory_only',
      NULLIF(v_governance ->> 'state_version', '')::BIGINT, 'memory.excluded',
      'admin_memory:blocked', 'blocked', 'eve_admin_memory', 'not_used',
      pg_catalog.jsonb_build_object('candidateIncluded', FALSE, 'exclusionSource', 'database_guard')::TEXT,
      pg_catalog.jsonb_build_object('stored', FALSE)::TEXT,
      'memory.excluded blocked. Rationale: The database write-time exclusion boundary rejected sensitive data before persistence.',
      pg_catalog.jsonb_build_object('source', 'eve_admin_memory_guard'),
      'eve-audit-v1'
    );
    RETURN NULL;
  END IF;

  v_next_version := v_entry.version + 1;

  UPDATE public.eve_admin_memory_entries
     SET category = p_category,
         title = v_title,
         content = v_content,
         version = v_next_version,
         source = 'manual',
         updated_at = pg_catalog.now()
   WHERE id = p_entry_id;

  INSERT INTO public.eve_admin_memory_history (
    entry_id, tenant_id, owner_profile_id, version, action, category,
    title, content, source, changed_by_profile_id
  ) VALUES (
    p_entry_id, p_tenant_id, v_profile, v_next_version, 'updated',
    p_category, v_title, v_content, 'manual', v_profile
  );

  INSERT INTO public.eve_audit_events (
    id, tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, tool_name, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    v_audit_id, p_tenant_id, v_ctx.actor_id::TEXT, v_profile, 'admin', 'admin',
    'authenticated_admin', v_ctx.actor_id::TEXT, 'eve-admin-memory', 'advisory_only',
    NULLIF(v_governance ->> 'state_version', '')::BIGINT, 'memory.update',
    'admin_memory:' || p_entry_id::TEXT, 'succeeded', 'eve_admin_memory', 'not_used',
    pg_catalog.jsonb_build_object('category', p_category, 'scope', 'admin_private')::TEXT,
    pg_catalog.jsonb_build_object('updated', TRUE, 'version', v_next_version)::TEXT,
    'memory.update succeeded. Rationale: The owning admin deliberately updated allowed advisory memory.',
    pg_catalog.jsonb_build_object('source', 'eve_admin_memory_guard'),
    'eve-audit-v1'
  );

  RETURN v_next_version;
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
