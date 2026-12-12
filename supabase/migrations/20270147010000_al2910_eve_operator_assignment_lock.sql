-- AL-2910 carry (lane A2b): an Eve write holds its operator's administrator
-- row and its operator's row on the operator list from its opening to its
-- end (ADR-0241:23-24).
--
-- 1. The administrator row (item 12). 20270145010000's
--    tenant_guard.begin_eve_operator_command checked the administrator flag
--    on the row tenant_guard.begin_human_command read, with no lock. A
--    demotion that committed between that read and the command's write did
--    not stop the write. The opening now re-reads the selected assignment
--    FOR SHARE, after begin_human_command has entered the organization, and
--    refuses (42501) unless the row is still the caller's live staff row
--    carrying the administrator flag. FOR SHARE conflicts with every UPDATE
--    of the row, so a demotion waits for the command's transaction to end; a
--    demotion already in flight makes the opening wait for it and then read
--    the row it committed, as tenant_guard.lock_live_assignment does for the
--    ministry lane. The guard role already holds SELECT and UPDATE on
--    authz.memberships and its tenant_guard_isolation policy admits the
--    organization it entered, so no grant changes for this.
-- 2. The operator row (fix round, item 2). The operator check of every Eve
--    write read authz.platform_operators with no lock
--    (private.is_platform_operator in the opening, platform.require_operator()
--    in the platform commands), so a removal by scripts/platform/operators.mjs
--    that committed between the check and the write did not stop the write.
--    private.lock_platform_operator_row(uuid), new, reads the row of the
--    login it is given FOR KEY SHARE and refuses (42501, 'platform: the
--    caller is not a platform operator') when there is none; each caller
--    passes its own caller, tenant_guard.caller_id() in the opening and the
--    v_operator that platform.require_operator() returned in a platform
--    command, as private.is_platform_operator(uuid) is called. FOR KEY
--    SHARE conflicts with DELETE, so a removal waits for the command's
--    transaction to end, and a command that reaches the row while a removal
--    is in flight waits for it and then finds no row. The script's SHARE ROW
--    EXCLUSIVE lock on the table does not conflict with the ROW SHARE lock a
--    row lock takes, so the two do not deadlock on the table. The helper is
--    a postgres-owned SECURITY DEFINER with an empty search path, VOLATILE
--    because it locks, that calls into no command schema (the catalog gate's
--    WRAPPER_DEFINER); no API role may execute it and only tenant_guard is
--    granted EXECUTE, so the guard gains no privilege on the list. The opening calls it in place of
--    private.is_platform_operator. The 19 platform Eve commands that write
--    call it as their first statement, after the platform.require_operator()
--    their DECLARE section runs; the six that only read (eve_history, the
--    governance view and the four retention lists) do not change.
-- 3. The wait (fix round, item 3). The migration's SET LOCAL lock_timeout
--    bounds only its own statements; it is not stored on any function, so
--    the waits above lasted as long as the calling session allowed: with
--    lock_timeout 0, a command behind a demotion or removal that did not
--    commit waited until the holder ended or the session's own
--    statement_timeout fired. The opening and the helper
--    now carry SET lock_timeout TO '5s' as a function mark: a lock either
--    of them waits for, the assignment FOR SHARE, the operator row FOR KEY
--    SHARE and any lock begin_human_command takes, is given up after five
--    seconds with 55P03, and the command ends there, refused, having
--    written nothing. The mark holds whatever the calling role or session
--    sets, and the caller's own setting returns when the function ends.
--
-- Expand-only. It adds one function and replaces 20 whole, each with every
-- mark restated from the catalog of a fresh replay: the opening
-- (postgres-owned, plpgsql, VOLATILE, PARALLEL UNSAFE, SECURITY INVOKER,
-- search_path '', and now lock_timeout '5s') and the 19 platform commands
-- (postgres-owned, plpgsql, VOLATILE, PARALLEL UNSAFE, SECURITY DEFINER,
-- search_path ''). CREATE OR REPLACE keeps their owners and grants: the
-- opening's EXECUTE stays with tenant_guard only, and each platform
-- command's with authenticated only.
--
-- Check begins
-- SELECT
--   (SELECT strpos(p.prosrc, 'FOR SHARE') > 0
--       AND strpos(p.prosrc, 'PERFORM private.lock_platform_operator_row(tenant_guard.caller_id());') > 0
--       AND strpos(p.prosrc, 'private.is_platform_operator') = 0
--      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--     WHERE n.nspname = 'tenant_guard'
--       AND p.proname = 'begin_eve_operator_command') AS opening_locks_both,
--   (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--     WHERE n.nspname = 'tenant_guard'
--       AND strpos(p.prosrc, 'begin_eve_operator_command(p_tenant_id)') > 0
--       AND p.proname <> 'begin_eve_operator_command') AS eve_operator_commands,
--   (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--     WHERE n.nspname = 'platform'
--       AND strpos(p.prosrc, 'PERFORM private.lock_platform_operator_row(v_operator);') > 0) AS platform_eve_writes,
--   (SELECT concat_ws(' ', pg_catalog.pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile,
--             (SELECT string_agg(a.grantee::regrole::text, ',' ORDER BY a.grantee::regrole::text)
--                FROM aclexplode(p.proacl) a
--               WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner))
--      FROM pg_proc p
--     WHERE p.oid = 'private.lock_platform_operator_row(uuid)'::regprocedure) AS helper,
--   (SELECT bool_and('lock_timeout=5s' = ANY (p.proconfig)) AND count(*) = 2
--      FROM pg_proc p
--     WHERE p.oid IN ('tenant_guard.begin_eve_operator_command(uuid)'::regprocedure,
--                     'private.lock_platform_operator_row(uuid)'::regprocedure)) AS waits_bounded;
-- -- Expected: true, 34, 19, 'postgres true v tenant_guard', true.
-- Check ends
--
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
--
-- -- The 19 platform Eve commands lose their first statement; each body is
-- -- otherwise the one this migration wrote, and pg_get_functiondef restates
-- -- its marks.
-- DO $down$
-- DECLARE
--   v_fn regprocedure;
-- BEGIN
--   FOR v_fn IN
--     SELECT p.oid::regprocedure
--       FROM pg_proc p
--       JOIN pg_namespace n ON n.oid = p.pronamespace
--      WHERE n.nspname = 'platform'
--        AND strpos(p.prosrc, 'PERFORM private.lock_platform_operator_row(v_operator);') > 0
--   LOOP
--     EXECUTE pg_catalog.replace(
--       pg_catalog.pg_get_functiondef(v_fn),
--       E'\n  PERFORM private.lock_platform_operator_row(v_operator);',
--       '');
--   END LOOP;
-- END
-- $down$;
--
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
--
-- DROP FUNCTION private.lock_platform_operator_row(uuid);
-- COMMIT;
-- Down ends

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.lock_platform_operator_row(p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET lock_timeout TO '5s'
 SET search_path TO ''
AS $function$
BEGIN
  PERFORM 1
     FROM authz.platform_operators AS o
    WHERE o.user_id = p_user_id
      FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'platform: the caller is not a platform operator'
      USING ERRCODE = '42501';
  END IF;
END;
$function$;

ALTER FUNCTION private.lock_platform_operator_row(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.lock_platform_operator_row(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.lock_platform_operator_row(uuid) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.begin_eve_operator_command(p_tenant_id uuid)
 RETURNS tenant_guard.command_context
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY INVOKER
 SET lock_timeout TO '5s'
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
  PERFORM private.lock_platform_operator_row(tenant_guard.caller_id());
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

CREATE OR REPLACE FUNCTION platform.set_eve_release_control(p_tenant_id uuid, p_mode text, p_expected_state_version bigint, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  governance public.eve_governance_state%ROWTYPE;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  v_profile := private.eve_launch_operator_profile(p_tenant_id, v_operator);
  IF p_mode IS NULL OR p_mode NOT IN ('disable', 'clear_emergency') THEN
    RAISE EXCEPTION 'invalid_eve_release_safety_control' USING ERRCODE = '22023';
  END IF;
  IF p_mode = 'disable' THEN
    RETURN private.eve_release_stop(
      p_tenant_id, 'disable', p_expected_state_version, p_reason,
      v_operator::TEXT, v_profile, 'super_admin', NULL
    );
  END IF;
  IF NOT public.is_eve_launch_safe_text(p_reason) THEN
    RAISE EXCEPTION 'invalid_eve_release_safety_control' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO governance FROM public.eve_governance_state
   WHERE id = 'global' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing_eve_governance_state' USING ERRCODE = 'P0002';
  END IF;
  IF governance.state_version IS DISTINCT FROM p_expected_state_version THEN
    RAISE EXCEPTION 'stale_eve_governance_state' USING ERRCODE = '40001';
  END IF;
  UPDATE public.eve_governance_state SET
    release_enabled = FALSE,
    emergency_off = FALSE,
    state_version = state_version + 1,
    updated_by_profile_id = v_profile,
    updated_at = pg_catalog.now()
  WHERE id = 'global' RETURNING * INTO governance;
  INSERT INTO public.eve_audit_events (
    tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    p_tenant_id, v_operator::TEXT, v_profile, 'super_admin',
    'admin', 'authenticated_admin', v_operator::TEXT, 'eve-final-launch-v1',
    governance.policy_status, governance.state_version,
    'launch.safety_control', 'eve:global', 'succeeded', 'not_used',
    pg_catalog.jsonb_build_object('mode', p_mode, 'reason', pg_catalog.btrim(p_reason))::TEXT,
    pg_catalog.jsonb_build_object(
      'releaseEnabled', governance.release_enabled,
      'emergencyOff', governance.emergency_off,
      'stateVersion', governance.state_version
    )::TEXT,
    'An authorized human used the existing Eve stop or emergency boundary.',
    pg_catalog.jsonb_build_object('operation', 'set_eve_release_control'), 'eve-audit-v1'
  );
  RETURN pg_catalog.jsonb_build_object('stateVersion', governance.state_version);
END;
$function$;

CREATE OR REPLACE FUNCTION platform.grant_eve_launch_permission(p_tenant_id uuid, p_profile_id uuid, p_permission text, p_enabled boolean, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  v_profile := private.eve_launch_operator_profile(p_tenant_id, v_operator);
  IF p_profile_id IS NULL OR p_permission IS NULL
     OR p_permission NOT IN ('release.review', 'release.activate')
     OR p_enabled IS NULL OR NOT public.is_eve_launch_safe_text(p_reason) THEN
    RAISE EXCEPTION 'invalid_eve_launch_permission' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM public.profiles AS p
      JOIN authz.memberships AS m ON m.user_id = p.user_id
     WHERE p.id = p_profile_id
       AND m.tenant_id = p_tenant_id
       AND m.is_active
       AND m.revoked_at IS NULL
       AND private.is_platform_operator(p.user_id)
  ) THEN
    RAISE EXCEPTION 'missing_eve_launch_grantee' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.eve_launch_permission_grants (
    tenant_id, profile_id, permission, is_active, granted_by_profile_id, reason
  ) VALUES (
    p_tenant_id, p_profile_id, p_permission, p_enabled, v_profile, pg_catalog.btrim(p_reason)
  ) ON CONFLICT (tenant_id, profile_id, permission) DO UPDATE SET
    is_active = EXCLUDED.is_active,
    granted_by_profile_id = EXCLUDED.granted_by_profile_id,
    reason = EXCLUDED.reason,
    updated_at = pg_catalog.now();
  INSERT INTO public.eve_audit_events (
    tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status, action, target,
    result, model_role, evidence_summary, change_summary, decision_summary,
    debug_metadata, redaction_version
  ) VALUES (
    p_tenant_id, v_operator::TEXT, v_profile, 'super_admin',
    'admin', 'authenticated_admin', v_operator::TEXT, 'eve-final-launch-v1',
    'permission_checked', 'launch.permission_set',
    'launch_permission:' || p_permission || ':' || p_profile_id,
    'succeeded', 'not_used',
    pg_catalog.jsonb_build_object('permission', p_permission, 'reason', pg_catalog.btrim(p_reason))::TEXT,
    pg_catalog.jsonb_build_object('enabled', p_enabled)::TEXT,
    'A platform owner deliberately changed a dedicated Eve launch permission.',
    pg_catalog.jsonb_build_object('operation', 'grant_eve_launch_permission'), 'eve-audit-v1'
  );
  RETURN pg_catalog.jsonb_build_object(
    'profileId', p_profile_id,
    'permission', p_permission,
    'enabled', p_enabled
  );
END;
$function$;

CREATE OR REPLACE FUNCTION platform.review_eve_launch_manifest(p_tenant_id uuid, p_manifest_id uuid, p_reviewer_role text, p_decision text, p_summary text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_audit UUID;
  manifest public.eve_launch_manifests%ROWTYPE;
  approval_count INTEGER;
  role_count INTEGER;
  rejection_count INTEGER;
  review_created_at TIMESTAMPTZ;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  v_profile := private.eve_launch_operator_profile(p_tenant_id, v_operator);
  IF p_reviewer_role IS NULL OR p_reviewer_role NOT IN ('release', 'security')
     OR p_decision IS NULL OR p_decision NOT IN ('approved', 'rejected')
     OR NOT public.is_eve_launch_safe_text(p_summary) THEN
    RAISE EXCEPTION 'invalid_eve_launch_review' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.eve_launch_permission_grants AS g
     WHERE g.tenant_id = p_tenant_id AND g.profile_id = v_profile
       AND g.permission = 'release.review' AND g.is_active
  ) THEN
    RAISE EXCEPTION 'eve_launch_review_permission_required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO manifest FROM public.eve_launch_manifests AS m
   WHERE m.id = p_manifest_id AND m.tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing_eve_launch_manifest' USING ERRCODE = 'P0002';
  END IF;
  IF v_profile = manifest.created_by_profile_id THEN
    RAISE EXCEPTION 'eve_launch_reviewer_not_independent' USING ERRCODE = '55000';
  END IF;
  IF manifest.status NOT IN ('evidence_passed', 'ready')
     OR manifest.expires_at <= pg_catalog.now()
     OR (manifest.evaluation ->> 'ready')::BOOLEAN IS NOT TRUE THEN
    RAISE EXCEPTION 'eve_launch_not_ready' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.eve_audit_events (
    tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    p_tenant_id, v_operator::TEXT, v_profile, 'super_admin',
    'admin', 'authenticated_admin', v_operator::TEXT, 'eve-final-launch-v1',
    'reviewed', manifest.governance_state_version, 'launch.manifest_reviewed',
    'launch_manifest:' || p_manifest_id,
    CASE WHEN p_decision = 'approved' THEN 'succeeded' ELSE 'blocked' END,
    'not_used', pg_catalog.jsonb_build_object('reviewerRole', p_reviewer_role)::TEXT,
    pg_catalog.jsonb_build_object('decision', p_decision)::TEXT,
    'A permissioned human reviewed target-bound launch evidence.',
    pg_catalog.jsonb_build_object('summary', pg_catalog.btrim(p_summary)), 'eve-audit-v1'
  ) RETURNING id INTO v_audit;
  INSERT INTO public.eve_launch_reviews (
    tenant_id, manifest_id, reviewer_profile_id, reviewer_role, decision,
    summary, audit_id
  ) VALUES (
    p_tenant_id, p_manifest_id, v_profile, p_reviewer_role,
    p_decision, pg_catalog.btrim(p_summary), v_audit
  ) ON CONFLICT (manifest_id, reviewer_profile_id) DO UPDATE SET
    reviewer_role = EXCLUDED.reviewer_role,
    decision = EXCLUDED.decision,
    summary = EXCLUDED.summary,
    audit_id = EXCLUDED.audit_id,
    updated_at = pg_catalog.now()
  RETURNING created_at INTO review_created_at;
  SELECT
    pg_catalog.count(*) FILTER (WHERE r.decision = 'approved'),
    pg_catalog.count(DISTINCT r.reviewer_role) FILTER (WHERE r.decision = 'approved'),
    pg_catalog.count(*) FILTER (WHERE r.decision = 'rejected')
  INTO approval_count, role_count, rejection_count
  FROM public.eve_launch_reviews AS r WHERE r.manifest_id = p_manifest_id;
  UPDATE public.eve_launch_manifests SET
    status = CASE
      WHEN rejection_count = 0 AND approval_count >= 2 AND role_count = 2 THEN 'ready'
      WHEN rejection_count > 0 THEN 'not_ready'
      ELSE 'evidence_passed'
    END
  WHERE id = p_manifest_id;
  RETURN pg_catalog.jsonb_build_object(
    'manifestId', p_manifest_id,
    'reviewerProfileId', v_profile,
    'reviewerRole', p_reviewer_role,
    'decision', p_decision,
    'summary', pg_catalog.btrim(p_summary),
    'createdAt', review_created_at
  );
END;
$function$;

CREATE OR REPLACE FUNCTION platform.activate_eve_launch_manifest(p_tenant_id uuid, p_manifest_id uuid, p_content_hash text, p_attestation_id uuid, p_expected_state_version bigint, p_justification text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_audit UUID;
  manifest public.eve_launch_manifests%ROWTYPE;
  governance public.eve_governance_state%ROWTYPE;
  runtime private.eve_launch_runtime_attestations%ROWTYPE;
  v_check JSONB;
  v_now TIMESTAMPTZ;
  launch_id UUID := gen_random_uuid();
  review_count INTEGER;
  review_role_count INTEGER;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  v_profile := private.eve_launch_operator_profile(p_tenant_id, v_operator);
  IF NOT public.is_eve_launch_safe_text(p_justification) THEN
    RAISE EXCEPTION 'invalid_eve_launch_activation' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.eve_launch_permission_grants AS g
     WHERE g.tenant_id = p_tenant_id AND g.profile_id = v_profile
       AND g.permission = 'release.activate' AND g.is_active
  ) THEN
    RAISE EXCEPTION 'eve_launch_activation_permission_required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO governance FROM public.eve_governance_state
   WHERE id = 'global' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing_eve_governance_state' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO manifest FROM public.eve_launch_manifests AS m
   WHERE m.id = p_manifest_id AND m.tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing_eve_launch_manifest' USING ERRCODE = 'P0002';
  END IF;
  v_now := pg_catalog.clock_timestamp();
  v_check := private.eve_launch_manifest_check(manifest.document, v_now);
  IF manifest.status <> 'ready' OR manifest.expires_at <= v_now
     OR (manifest.evaluation ->> 'ready')::BOOLEAN IS NOT TRUE
     OR (v_check ->> 'valid')::BOOLEAN IS NOT TRUE
     OR (v_check -> 'evaluation' ->> 'ready')::BOOLEAN IS NOT TRUE
     OR manifest.content_hash IS DISTINCT FROM v_check ->> 'contentHash' THEN
    RAISE EXCEPTION 'eve_launch_not_ready' USING ERRCODE = '55000';
  END IF;
  UPDATE private.eve_launch_runtime_attestations AS a SET consumed_at = v_now
   WHERE a.id = p_attestation_id
     AND a.tenant_id = p_tenant_id
     AND a.manifest_id = p_manifest_id
     AND a.operator_id = v_operator
     AND a.consumed_at IS NULL
     AND a.attested_at > v_now - INTERVAL '5 minutes'
  RETURNING a.* INTO runtime;
  IF NOT FOUND
     OR manifest.content_hash IS DISTINCT FROM p_content_hash
     OR runtime.target IS DISTINCT FROM manifest.document -> 'target' THEN
    RAISE EXCEPTION 'eve_launch_target_mismatch' USING ERRCODE = '55000';
  END IF;
  SELECT pg_catalog.count(*), pg_catalog.count(DISTINCT r.reviewer_role)
    INTO review_count, review_role_count
    FROM public.eve_launch_reviews AS r
   WHERE r.manifest_id = p_manifest_id AND r.decision = 'approved';
  IF review_count < 2 OR review_role_count <> 2 OR EXISTS (
    SELECT 1 FROM public.eve_launch_reviews AS r
     WHERE r.manifest_id = p_manifest_id AND r.decision = 'rejected'
  ) THEN
    RAISE EXCEPTION 'eve_launch_reviews_incomplete' USING ERRCODE = '55000';
  END IF;
  IF governance.state_version IS DISTINCT FROM p_expected_state_version
     OR manifest.governance_state_version IS DISTINCT FROM governance.state_version THEN
    RAISE EXCEPTION 'stale_eve_governance_state' USING ERRCODE = '40001';
  END IF;
  IF governance.release_enabled OR governance.emergency_off
     OR governance.policy_status IS DISTINCT FROM 'ready'
     OR COALESCE((governance.kill_switch_state ->> 'all_automation')::BOOLEAN, TRUE)
     OR COALESCE((governance.kill_switch_state ->> 'active_runs')::BOOLEAN, TRUE)
     OR COALESCE((governance.kill_switch_state ->> 'github_actions')::BOOLEAN, TRUE)
     OR COALESCE((governance.kill_switch_state ->> 'production_writes')::BOOLEAN, TRUE)
     OR COALESCE((governance.kill_switch_state ->> 'sandbox_networking')::BOOLEAN, TRUE)
     OR COALESCE((governance.kill_switch_state ->> 'dynamic_workflows')::BOOLEAN, TRUE)
     OR COALESCE((governance.kill_switch_state ->> 'model_policy_changes')::BOOLEAN, TRUE) THEN
    RAISE EXCEPTION 'eve_launch_blocked' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.eve_model_policies AS p
     WHERE p.scope_type = 'platform' AND p.tenant_id IS NULL
       AND p.status = 'active' AND p.eval_status = 'passed'
       AND p.version = manifest.policy_version
       AND p.policy_hash = manifest.model_policy_revision
  ) THEN
    RAISE EXCEPTION 'eve_launch_target_mismatch' USING ERRCODE = '55000';
  END IF;
  UPDATE public.eve_governance_state SET
    release_enabled = TRUE,
    state_version = state_version + 1,
    updated_by_profile_id = v_profile,
    updated_at = v_now
  WHERE id = 'global' RETURNING * INTO governance;
  INSERT INTO public.eve_audit_events (
    tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version, created_at, expires_at
  ) VALUES (
    p_tenant_id, v_operator::TEXT, v_profile, 'super_admin',
    'admin', 'authenticated_admin', v_operator::TEXT, 'eve-final-launch-v1',
    governance.policy_status, governance.state_version, 'launch.activated',
    'launch_manifest:' || p_manifest_id, 'succeeded', 'not_used',
    pg_catalog.jsonb_build_object(
      'manifestId', p_manifest_id, 'contentHash', p_content_hash,
      'environment', manifest.environment, 'revision', manifest.revision,
      'deploymentId', manifest.deployment_id, 'attestationId', p_attestation_id, 'justification', pg_catalog.btrim(p_justification)
    )::TEXT,
    pg_catalog.jsonb_build_object('releaseEnabled', TRUE, 'stateVersion', governance.state_version)::TEXT,
    'A permissioned human activated the existing Eve release switch for one reviewed target.',
    pg_catalog.jsonb_build_object('operation', 'activate_eve_launch_manifest'), 'eve-audit-v1', v_now, v_now + INTERVAL '180 days'
  ) RETURNING id INTO v_audit;
  INSERT INTO public.eve_launch_records (
    id, tenant_id, manifest_id, status, activated_by_profile_id,
    activation_audit_id, activated_at, created_at, canary_deadline
  ) VALUES (
    launch_id, p_tenant_id, p_manifest_id, 'active', v_profile,
    v_audit, v_now, v_now, v_now + INTERVAL '15 minutes'
  );
  UPDATE public.eve_launch_manifests SET status = 'active' WHERE id = p_manifest_id;
  RETURN pg_catalog.jsonb_build_object('launchId', launch_id, 'stateVersion', governance.state_version);
END;
$function$;

CREATE OR REPLACE FUNCTION platform.close_eve_launch_canary(p_tenant_id uuid, p_launch_id uuid, p_status text, p_results jsonb, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_audit UUID;
  launch public.eve_launch_records%ROWTYPE;
  governance public.eve_governance_state%ROWTYPE;
  required_keys CONSTANT TEXT[] := ARRAY[
    'state_visible', 'trigger_gate_current', 'audit_recorded',
    'budget_enforced', 'notification_safe', 'non_destructive_canary'
  ];
  key TEXT;
  v_closed TEXT;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  v_profile := private.eve_launch_operator_profile(p_tenant_id, v_operator);
  IF p_status IS NULL OR p_status NOT IN ('completed', 'failed')
     OR p_results IS NULL OR pg_catalog.jsonb_typeof(p_results) <> 'object'
     OR NOT (p_results ?& required_keys) OR p_results - required_keys <> '{}'::JSONB
     OR NOT public.is_eve_launch_safe_text(p_reason) THEN
    RAISE EXCEPTION 'invalid_eve_launch_canary' USING ERRCODE = '22023';
  END IF;
  FOREACH key IN ARRAY required_keys LOOP
    IF pg_catalog.jsonb_typeof(p_results -> key) <> 'boolean' THEN
      RAISE EXCEPTION 'invalid_eve_launch_canary' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM public.eve_launch_permission_grants AS g
     WHERE g.tenant_id = p_tenant_id AND g.profile_id = v_profile
       AND g.permission = 'release.activate' AND g.is_active
  ) THEN
    RAISE EXCEPTION 'eve_launch_activation_permission_required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO governance FROM public.eve_governance_state
   WHERE id = 'global' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing_eve_governance_state' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO launch FROM public.eve_launch_records AS l
   WHERE l.id = p_launch_id AND l.tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing_eve_launch_record' USING ERRCODE = 'P0002';
  END IF;
  IF launch.status <> 'active' THEN
    RAISE EXCEPTION 'stale_eve_launch_manifest' USING ERRCODE = '40001';
  END IF;
  IF p_status = 'completed' AND (
    launch.canary_deadline <= pg_catalog.clock_timestamp() OR EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_each(p_results) AS item WHERE item.value <> 'true'::JSONB
    )
  ) THEN
    RAISE EXCEPTION 'eve_launch_not_ready' USING ERRCODE = '55000';
  END IF;
  IF p_status = 'completed' AND (
    governance.release_enabled IS DISTINCT FROM TRUE
    OR governance.emergency_off IS DISTINCT FROM FALSE
    OR governance.policy_status IS DISTINCT FROM 'ready'
    OR COALESCE((governance.kill_switch_state ->> 'all_automation')::BOOLEAN, TRUE)
    OR COALESCE((governance.kill_switch_state ->> 'active_runs')::BOOLEAN, TRUE)
    OR COALESCE((governance.kill_switch_state ->> 'github_actions')::BOOLEAN, TRUE)
    OR COALESCE((governance.kill_switch_state ->> 'production_writes')::BOOLEAN, TRUE)
    OR COALESCE((governance.kill_switch_state ->> 'sandbox_networking')::BOOLEAN, TRUE)
    OR COALESCE((governance.kill_switch_state ->> 'dynamic_workflows')::BOOLEAN, TRUE)
    OR COALESCE((governance.kill_switch_state ->> 'model_policy_changes')::BOOLEAN, TRUE)
  ) THEN
    RAISE EXCEPTION 'eve_launch_blocked' USING ERRCODE = '55000';
  END IF;
  IF p_status = 'failed' THEN
    UPDATE public.eve_governance_state SET
      release_enabled = FALSE, emergency_off = TRUE,
      kill_switch_state = pg_catalog.jsonb_set(
        pg_catalog.jsonb_set(kill_switch_state, '{all_automation}', 'true'::JSONB, FALSE),
        '{active_runs}', 'true'::JSONB, FALSE
      ),
      state_version = state_version + 1,
      updated_by_profile_id = v_profile,
      updated_at = pg_catalog.now()
    WHERE id = 'global' RETURNING * INTO governance;
  END IF;
  v_closed := CASE WHEN p_status = 'completed' THEN 'completed' ELSE 'rolled_back' END;
  INSERT INTO public.eve_audit_events (
    tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    p_tenant_id, v_operator::TEXT, v_profile, 'super_admin',
    'admin', 'authenticated_admin', v_operator::TEXT, 'eve-final-launch-v1',
    governance.policy_status, governance.state_version, 'launch.canary_closed',
    'launch:' || p_launch_id,
    CASE WHEN p_status = 'completed' THEN 'succeeded' ELSE 'failed' END,
    'not_used',
    pg_catalog.jsonb_build_object('results', p_results, 'reason', pg_catalog.btrim(p_reason))::TEXT,
    pg_catalog.jsonb_build_object(
      'launchStatus', v_closed,
      'releaseEnabled', governance.release_enabled,
      'emergencyOff', governance.emergency_off
    )::TEXT,
    'The bounded post-activation canary was closed through the fail-safe launch boundary.',
    pg_catalog.jsonb_build_object('operation', 'close_eve_launch_canary'), 'eve-audit-v1'
  ) RETURNING id INTO v_audit;
  UPDATE public.eve_launch_records SET
    status = v_closed, canary_results = p_results,
    close_audit_id = v_audit, closed_at = pg_catalog.now()
  WHERE id = p_launch_id;
  UPDATE public.eve_launch_manifests SET status = v_closed
  WHERE id = launch.manifest_id;
  RETURN pg_catalog.jsonb_build_object('launchId', p_launch_id, 'status', v_closed);
END;
$function$;

CREATE OR REPLACE FUNCTION platform.set_eve_kill_switch(p_tenant_id uuid, p_switch_key text, p_enabled boolean, p_expected_state_version bigint, p_audit_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  v_profile := private.eve_operator_active_member_profile(p_tenant_id, v_operator);
  RETURN public.set_eve_kill_switch(
    p_switch_key,
    p_enabled,
    p_expected_state_version,
    COALESCE(p_audit_id, pg_catalog.gen_random_uuid()),
    v_profile::TEXT,
    v_profile,
    'super_admin',
    p_tenant_id,
    'authenticated_admin',
    v_profile::TEXT,
    p_reason
  );
END;
$function$;

CREATE OR REPLACE FUNCTION platform.create_eve_model_policy_draft(p_tenant_id uuid, p_policy jsonb, p_policy_hash text, p_audit_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_res JSONB;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  v_profile := private.eve_operator_active_member_profile(p_tenant_id, v_operator);
  v_res := private.eve_model_policy_mutate(
    'draft',
    p_tenant_id,
    v_profile,
    'super_admin',
    pg_catalog.jsonb_build_object(
      'policy', p_policy,
      'policy_hash', p_policy_hash,
      'audit_id', COALESCE(p_audit_id, pg_catalog.gen_random_uuid())
    )
  );
  RETURN NULLIF(v_res ->> 'id', '')::UUID;
END;
$function$;

CREATE OR REPLACE FUNCTION platform.evaluate_eve_model_policy_draft(p_tenant_id uuid, p_policy_id uuid, p_policy_hash text, p_eval_status text, p_eval_summary jsonb, p_audit_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_res JSONB;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  v_profile := private.eve_operator_active_member_profile(p_tenant_id, v_operator);
  v_res := private.eve_model_policy_mutate(
    'evaluate',
    p_tenant_id,
    v_profile,
    'super_admin',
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

CREATE OR REPLACE FUNCTION platform.activate_eve_model_policy(p_tenant_id uuid, p_policy_id uuid, p_expected_active_policy_id uuid, p_audit_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_res JSONB;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  v_profile := private.eve_operator_active_member_profile(p_tenant_id, v_operator);
  v_res := private.eve_model_policy_mutate(
    'activate',
    p_tenant_id,
    v_profile,
    'super_admin',
    pg_catalog.jsonb_build_object(
      'policy_id', p_policy_id,
      'expected_active_policy_id', p_expected_active_policy_id,
      'audit_id', COALESCE(p_audit_id, pg_catalog.gen_random_uuid())
    )
  );
  RETURN COALESCE((v_res ->> 'ok')::BOOLEAN, FALSE);
END;
$function$;

CREATE OR REPLACE FUNCTION platform.rollback_eve_model_policy(p_tenant_id uuid, p_expected_active_policy_id uuid, p_audit_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_res JSONB;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  v_profile := private.eve_operator_active_member_profile(p_tenant_id, v_operator);
  v_res := private.eve_model_policy_mutate(
    'rollback',
    p_tenant_id,
    v_profile,
    'super_admin',
    pg_catalog.jsonb_build_object(
      'expected_active_policy_id', p_expected_active_policy_id,
      'audit_id', COALESCE(p_audit_id, pg_catalog.gen_random_uuid())
    )
  );
  RETURN COALESCE((v_res ->> 'ok')::BOOLEAN, FALSE);
END;
$function$;

CREATE OR REPLACE FUNCTION platform.apply_eve_model_budget_override(p_tenant_id uuid, p_override_id uuid, p_policy_id uuid, p_scope_type text, p_scope_id text, p_additional_usd_micros bigint, p_additional_input_tokens bigint, p_additional_output_tokens bigint, p_additional_requests bigint, p_expires_at timestamp with time zone, p_reason text, p_audit_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_res JSONB;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  v_profile := private.eve_operator_active_member_profile(p_tenant_id, v_operator);
  v_res := private.eve_model_policy_mutate(
    'budget_override',
    p_tenant_id,
    v_profile,
    'super_admin',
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

CREATE OR REPLACE FUNCTION platform.eve_retention_claim_artifact(p_artifact_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_tenant UUID;
  v_owner UUID;
  v_category TEXT;
  v_bucket TEXT;
  v_path TEXT;
  v_status TEXT;
  v_expires_at TIMESTAMPTZ;
  v_started_at TIMESTAMPTZ;
  v_reclaimed BOOLEAN;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  SELECT a.tenant_id INTO v_tenant
    FROM public.eve_replay_artifacts AS a
   WHERE a.id = p_artifact_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'artifact_id', p_artifact_id);
  END IF;

  SELECT a.owner_profile_id, a.category, a.storage_bucket, a.storage_path,
         a.status, a.expires_at, a.deletion_started_at
    INTO v_owner, v_category, v_bucket, v_path, v_status, v_expires_at, v_started_at
    FROM public.eve_replay_artifacts AS a
   WHERE a.id = p_artifact_id AND a.tenant_id = v_tenant
   FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'artifact_id', p_artifact_id, 'claimed', FALSE, 'busy', TRUE
    );
  END IF;

  IF v_status NOT IN ('upload_pending', 'available', 'delete_pending')
     OR v_expires_at > pg_catalog.clock_timestamp()
     OR v_started_at > pg_catalog.clock_timestamp() - INTERVAL '15 minutes'
     OR EXISTS (
       SELECT 1 FROM public.eve_retention_holds AS h
        WHERE h.tenant_id = v_tenant AND h.status = 'active'
          AND ((h.scope_type = 'artifact' AND h.target_id = p_artifact_id::TEXT)
            OR (h.scope_type = 'category' AND h.target_id = v_category))
     ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'artifact_id', p_artifact_id, 'claimed', FALSE
    );
  END IF;

  v_reclaimed := v_started_at IS NOT NULL;
  UPDATE public.eve_replay_artifacts AS a
     SET status = 'delete_pending',
         deletion_started_at = pg_catalog.clock_timestamp(),
         storage_deleted_at = NULL,
         updated_at = pg_catalog.clock_timestamp()
   WHERE a.id = p_artifact_id AND a.tenant_id = v_tenant
  RETURNING a.deletion_started_at INTO v_started_at;

  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, actor_profile_id, action, target_type, target_id, detail
  ) VALUES (
    v_tenant, v_owner, 'artifact.expiry_claimed', 'artifact', p_artifact_id::TEXT,
    pg_catalog.jsonb_build_object('status', 'delete_pending')
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_tenant, 'artifact_id', p_artifact_id, 'claimed', TRUE,
    'storage_bucket', v_bucket, 'storage_path', v_path,
    'deletion_started_at', v_started_at, 'reclaimed', v_reclaimed
  );
END;
$function$;

CREATE OR REPLACE FUNCTION platform.eve_retention_release_artifact(p_artifact_id uuid, p_deletion_started_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_tenant UUID;
  v_status TEXT;
  v_started_at TIMESTAMPTZ;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  SELECT a.tenant_id INTO v_tenant FROM public.eve_replay_artifacts AS a WHERE a.id = p_artifact_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'artifact_id', p_artifact_id);
  END IF;

  SELECT a.status, a.deletion_started_at INTO v_status, v_started_at
    FROM public.eve_replay_artifacts AS a
   WHERE a.id = p_artifact_id AND a.tenant_id = v_tenant
   FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'artifact_id', p_artifact_id, 'released', FALSE, 'busy', TRUE
    );
  END IF;

  IF v_status <> 'delete_pending' OR p_deletion_started_at IS NULL
     OR v_started_at IS DISTINCT FROM p_deletion_started_at THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'artifact_id', p_artifact_id, 'released', FALSE
    );
  END IF;

  UPDATE public.eve_replay_artifacts AS a
     SET deletion_started_at = NULL, updated_at = pg_catalog.clock_timestamp()
   WHERE a.id = p_artifact_id AND a.tenant_id = v_tenant;

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_tenant, 'artifact_id', p_artifact_id, 'released', TRUE
  );
END;
$function$;

CREATE OR REPLACE FUNCTION platform.eve_retention_finalize_artifact(p_artifact_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_tenant UUID;
  v_owner UUID;
  v_category TEXT;
  v_status TEXT;
  v_started_at TIMESTAMPTZ;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  SELECT a.tenant_id INTO v_tenant FROM public.eve_replay_artifacts AS a WHERE a.id = p_artifact_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'artifact_id', p_artifact_id);
  END IF;

  SELECT a.owner_profile_id, a.category, a.status, a.deletion_started_at
    INTO v_owner, v_category, v_status, v_started_at
    FROM public.eve_replay_artifacts AS a
   WHERE a.id = p_artifact_id AND a.tenant_id = v_tenant
   FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'artifact_id', p_artifact_id, 'expired', FALSE, 'busy', TRUE
    );
  END IF;

  IF v_status <> 'delete_pending' OR v_started_at IS NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'artifact_id', p_artifact_id, 'expired', FALSE
    );
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.eve_retention_holds AS h
     WHERE h.tenant_id = v_tenant AND h.status = 'active'
       AND ((h.scope_type = 'artifact' AND h.target_id = p_artifact_id::TEXT)
         OR (h.scope_type = 'category' AND h.target_id = v_category))
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'artifact_id', p_artifact_id, 'expired', FALSE, 'held', TRUE
    );
  END IF;

  UPDATE public.eve_replay_artifacts AS a
     SET status = 'expired',
         deletion_started_at = NULL,
         storage_deleted_at = pg_catalog.clock_timestamp(),
         updated_at = pg_catalog.clock_timestamp()
   WHERE a.id = p_artifact_id AND a.tenant_id = v_tenant;

  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, actor_profile_id, action, target_type, target_id
  ) VALUES (
    v_tenant, v_owner, 'artifact.expired', 'artifact', p_artifact_id::TEXT
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_tenant, 'artifact_id', p_artifact_id, 'expired', TRUE
  );
END;
$function$;

CREATE OR REPLACE FUNCTION platform.eve_retention_expire_audit_event(p_audit_event_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_tenant UUID;
  v_lock_timeout TEXT;
  v_category TEXT;
  v_created_at TIMESTAMPTZ;
  v_expires_at TIMESTAMPTZ;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  SELECT e.tenant_id INTO v_tenant FROM public.eve_audit_events AS e WHERE e.id = p_audit_event_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'audit_event_id', p_audit_event_id);
  END IF;

  v_lock_timeout := pg_catalog.current_setting('lock_timeout');
  PERFORM pg_catalog.set_config('lock_timeout', '2s', TRUE);
  BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('eve_retention:record_hold_expiry', 0));
  EXCEPTION WHEN lock_not_available THEN
    PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, TRUE);
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'audit_event_id', p_audit_event_id, 'expired', FALSE, 'busy', TRUE
    );
  END;
  PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, TRUE);

  SELECT e.retention_category, e.created_at, e.expires_at
    INTO v_category, v_created_at, v_expires_at
    FROM public.eve_audit_events AS e
   WHERE e.id = p_audit_event_id AND e.tenant_id = v_tenant
   FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'audit_event_id', p_audit_event_id, 'expired', FALSE, 'busy', TRUE
    );
  END IF;

  IF v_expires_at > pg_catalog.clock_timestamp()
     OR EXISTS (
       SELECT 1 FROM public.eve_retention_holds AS h
        WHERE h.tenant_id = v_tenant AND h.status = 'active'
          AND ((h.scope_type = 'audit_event' AND h.target_id = p_audit_event_id::TEXT)
            OR (h.scope_type = 'category' AND h.target_id = v_category))
     ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'audit_event_id', p_audit_event_id, 'expired', FALSE
    );
  END IF;

  BEGIN
    DELETE FROM public.eve_audit_events AS e WHERE e.id = p_audit_event_id AND e.tenant_id = v_tenant;
  EXCEPTION WHEN foreign_key_violation THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'audit_event_id', p_audit_event_id, 'expired', FALSE, 'referenced', TRUE
    );
  END;

  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, action, target_type, target_id, detail
  ) VALUES (
    v_tenant, 'records.expired', 'audit_event', p_audit_event_id::TEXT,
    pg_catalog.jsonb_build_object(
      'retentionCategory', v_category,
      'recordCreatedAt', v_created_at,
      'retentionExpiresAt', v_expires_at
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_tenant, 'audit_event_id', p_audit_event_id, 'expired', TRUE
  );
END;
$function$;

CREATE OR REPLACE FUNCTION platform.eve_retention_expire_run_summary(p_run_summary_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_tenant UUID;
  v_lock_timeout TEXT;
  v_category TEXT;
  v_created_at TIMESTAMPTZ;
  v_expires_at TIMESTAMPTZ;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  SELECT s.tenant_id INTO v_tenant FROM public.eve_run_summaries AS s WHERE s.id = p_run_summary_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'run_summary_id', p_run_summary_id);
  END IF;

  v_lock_timeout := pg_catalog.current_setting('lock_timeout');
  PERFORM pg_catalog.set_config('lock_timeout', '2s', TRUE);
  BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('eve_retention:record_hold_expiry', 0));
  EXCEPTION WHEN lock_not_available THEN
    PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, TRUE);
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'run_summary_id', p_run_summary_id, 'expired', FALSE, 'busy', TRUE
    );
  END;
  PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, TRUE);

  SELECT s.retention_category, s.created_at, s.expires_at
    INTO v_category, v_created_at, v_expires_at
    FROM public.eve_run_summaries AS s
   WHERE s.id = p_run_summary_id AND s.tenant_id = v_tenant
   FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'run_summary_id', p_run_summary_id, 'expired', FALSE, 'busy', TRUE
    );
  END IF;

  IF v_expires_at > pg_catalog.clock_timestamp()
     OR EXISTS (
       SELECT 1 FROM public.eve_retention_holds AS h
        WHERE h.tenant_id = v_tenant AND h.status = 'active'
          AND ((h.scope_type = 'run_summary' AND h.target_id = p_run_summary_id::TEXT)
            OR (h.scope_type = 'category' AND h.target_id = v_category))
     ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'run_summary_id', p_run_summary_id, 'expired', FALSE
    );
  END IF;

  BEGIN
    DELETE FROM public.eve_run_summaries AS s WHERE s.id = p_run_summary_id AND s.tenant_id = v_tenant;
  EXCEPTION WHEN foreign_key_violation THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'run_summary_id', p_run_summary_id, 'expired', FALSE, 'referenced', TRUE
    );
  END;

  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, action, target_type, target_id, detail
  ) VALUES (
    v_tenant, 'records.expired', 'run_summary', p_run_summary_id::TEXT,
    pg_catalog.jsonb_build_object(
      'retentionCategory', v_category,
      'recordCreatedAt', v_created_at,
      'retentionExpiresAt', v_expires_at
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_tenant, 'run_summary_id', p_run_summary_id, 'expired', TRUE
  );
END;
$function$;

CREATE OR REPLACE FUNCTION platform.eve_retention_expire_unowned(p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  RETURN public.expire_eve_unowned_retention_records(p_limit);
END;
$function$;

CREATE OR REPLACE FUNCTION platform.eve_retention_expire_notification(p_notification_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_tenant UUID;
  v_record public.eve_notification_records;
  v_lock_timeout TEXT;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  SELECT r.tenant_id INTO v_tenant FROM public.eve_notification_records AS r WHERE r.id = p_notification_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'notification_id', p_notification_id);
  END IF;

  v_lock_timeout := pg_catalog.current_setting('lock_timeout');
  PERFORM pg_catalog.set_config('lock_timeout', '2s', TRUE);
  BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('eve_retention:record_hold_expiry', 0));
  EXCEPTION WHEN lock_not_available THEN
    PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, TRUE);
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'notification_id', p_notification_id, 'expired', FALSE, 'busy', TRUE
    );
  END;
  PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, TRUE);

  SELECT r.* INTO v_record
    FROM public.eve_notification_records AS r
   WHERE r.id = p_notification_id AND r.tenant_id = v_tenant
   FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'notification_id', p_notification_id, 'expired', FALSE, 'busy', TRUE
    );
  END IF;

  IF v_record.retention_expires_at > pg_catalog.clock_timestamp()
     OR EXISTS (
       SELECT 1 FROM public.eve_retention_holds AS h
        WHERE h.tenant_id = v_tenant AND h.status = 'active'
          AND h.scope_type = 'category' AND h.target_id = v_record.retention_category
     ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'notification_id', p_notification_id, 'expired', FALSE
    );
  END IF;

  DELETE FROM public.eve_notification_records AS r WHERE r.id = p_notification_id AND r.tenant_id = v_tenant;

  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, action, target_type, target_id, detail
  ) VALUES (
    v_tenant, 'records.expired', 'notification_record', v_record.id::TEXT,
    pg_catalog.jsonb_build_object(
      'retentionCategory', v_record.retention_category,
      'recordCreatedAt', v_record.created_at,
      'retentionExpiresAt', v_record.retention_expires_at
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_tenant, 'notification_id', p_notification_id, 'expired', TRUE
  );
END;
$function$;

CREATE OR REPLACE FUNCTION platform.eve_retention_expire_manifest(p_manifest_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator UUID := platform.require_operator();
  v_tenant UUID;
  v_timeout TEXT;
  v_busy BOOLEAN := FALSE;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  SELECT m.tenant_id INTO v_tenant FROM public.eve_launch_manifests AS m WHERE m.id = p_manifest_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'manifest_id', p_manifest_id);
  END IF;

  v_timeout := pg_catalog.current_setting('lock_timeout');
  PERFORM pg_catalog.set_config('lock_timeout', '2s', TRUE);
  BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('eve_retention:record_hold_expiry', 0));
  EXCEPTION WHEN lock_not_available THEN
    v_busy := TRUE;
  END;
  PERFORM pg_catalog.set_config('lock_timeout', v_timeout, TRUE);

  IF v_busy OR NOT private.try_lock_eve_launch_manifest(v_tenant, p_manifest_id) THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant, 'manifest_id', p_manifest_id, 'removed', FALSE, 'busy', TRUE
    );
  END IF;

  DELETE FROM public.eve_launch_manifests AS m
   WHERE m.id = p_manifest_id
     AND m.tenant_id = v_tenant
     AND m.retention_expires_at <= pg_catalog.clock_timestamp()
     AND m.status IN ('not_ready', 'evidence_passed', 'completed', 'rolled_back', 'expired')
     AND NOT EXISTS (
       SELECT 1 FROM public.eve_retention_holds AS h
        WHERE h.tenant_id = v_tenant AND h.status = 'active'
          AND h.scope_type = 'category' AND h.target_id = m.retention_category
     );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_tenant, 'manifest_id', p_manifest_id, 'removed', FOUND
  );
END;
$function$;

COMMIT;
