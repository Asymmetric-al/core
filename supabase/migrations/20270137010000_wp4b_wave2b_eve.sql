-- WP4b Wave 2B (AL-2677): Move remaining Eve assistant routes and runtime onto
-- caller-token RLS, tenant_guard human commands, platform operator commands,
-- and anchor-derived background worker commands; close 15 eve_* deny-by-default
-- RLS exceptions; rewrite private.derive_eve_run_summary_tenant() off
-- profiles.tenant_id (unblocking WP5).
--
-- Down (operator last resort, only after the application build calling these
-- commands is rolled back; run in a single transaction, then notify PostgREST):
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION IF EXISTS public.create_eve_admin_memory_entry(uuid, text, text, text, text, text, uuid);
--   DROP FUNCTION IF EXISTS public.update_eve_admin_memory_entry(uuid, uuid, bigint, text, text, text, uuid);
--   DROP FUNCTION IF EXISTS public.delete_eve_admin_memory_entry(uuid, uuid, bigint, uuid);
--   DROP FUNCTION IF EXISTS public.set_eve_admin_memory_auto_save_setting(uuid, text, boolean, uuid);
--   DROP FUNCTION IF EXISTS public.consult_eve_policy_for_session(uuid, text, text, uuid, uuid, uuid);
--   DROP FUNCTION IF EXISTS public.consult_eve_runtime_budget_for_session(uuid, text, text, uuid, uuid, text);
--   DROP FUNCTION IF EXISTS public.request_eve_policy_approval_for_session(uuid, text, text, uuid);
--   DROP FUNCTION IF EXISTS public.decide_eve_policy_approval_for_session(uuid, uuid, boolean, text, uuid);
--   DROP FUNCTION IF EXISTS public.append_eve_audit_event_for_session(uuid, jsonb);
--   DROP FUNCTION IF EXISTS public.read_eve_governance_snapshot_for_session(uuid);
--   DROP FUNCTION IF EXISTS public.read_eve_approval_policy_catalog_for_session(uuid);
--   DROP FUNCTION IF EXISTS public.read_eve_retention_categories_for_session(uuid);
--   DROP FUNCTION IF EXISTS public.record_eve_governance_decision_for_session(uuid, jsonb);
--   DROP FUNCTION IF EXISTS public.read_eve_model_policy_catalog(uuid, integer);
--   DROP FUNCTION IF EXISTS public.read_eve_model_policy_by_id(uuid, uuid);
--   DROP FUNCTION IF EXISTS public.create_eve_model_policy_draft_for_session(uuid, jsonb, text, uuid);
--   DROP FUNCTION IF EXISTS public.evaluate_eve_model_policy_draft_for_session(uuid, uuid, text, text, jsonb, uuid);
--   DROP FUNCTION IF EXISTS public.activate_eve_model_policy_for_session(uuid, uuid, uuid, uuid);
--   DROP FUNCTION IF EXISTS public.rollback_eve_model_policy_for_session(uuid, uuid, uuid);
--   DROP FUNCTION IF EXISTS public.apply_eve_model_budget_override_for_session(uuid, uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text, uuid);
--   DROP FUNCTION IF EXISTS public.claim_eve_session_ownership_for_session(uuid, text, text);
--   DROP FUNCTION IF EXISTS public.assert_eve_session_ownership_for_session(uuid, text);
--   DROP FUNCTION IF EXISTS public.append_eve_shared_context_claim_for_session(uuid, jsonb, jsonb);
--   DROP FUNCTION IF EXISTS public.resolve_eve_shared_context_conflict_for_session(uuid, jsonb);
--   DROP FUNCTION IF EXISTS public.set_eve_kill_switch_for_operator(uuid, text, boolean, bigint, uuid, text);
--   DROP FUNCTION IF EXISTS public.read_eve_governance_view_for_operator(uuid);
--   DROP FUNCTION IF EXISTS public.attest_eve_launch_runtime_for_operator(uuid, uuid, jsonb);
--   DROP FUNCTION IF EXISTS public.platform_create_eve_model_policy_draft(uuid, jsonb, text, uuid);
--   DROP FUNCTION IF EXISTS public.platform_evaluate_eve_model_policy_draft(uuid, uuid, text, text, jsonb, uuid);
--   DROP FUNCTION IF EXISTS public.platform_activate_eve_model_policy(uuid, uuid, uuid, uuid);
--   DROP FUNCTION IF EXISTS public.platform_rollback_eve_model_policy(uuid, uuid, uuid);
--   DROP FUNCTION IF EXISTS public.platform_apply_eve_model_budget_override(uuid, uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text, uuid);
--   DROP FUNCTION IF EXISTS public.platform_eve_retention_list_expired_artifacts(integer);
--   DROP FUNCTION IF EXISTS public.platform_eve_retention_claim_artifact(uuid);
--   DROP FUNCTION IF EXISTS public.platform_eve_retention_release_artifact(uuid, timestamptz);
--   DROP FUNCTION IF EXISTS public.platform_eve_retention_finalize_artifact(uuid);
--   DROP FUNCTION IF EXISTS public.platform_eve_retention_list_expired_records(integer);
--   DROP FUNCTION IF EXISTS public.platform_eve_retention_expire_audit_event(uuid);
--   DROP FUNCTION IF EXISTS public.platform_eve_retention_expire_run_summary(uuid);
--   DROP FUNCTION IF EXISTS public.platform_eve_retention_expire_unowned(integer);
--   DROP FUNCTION IF EXISTS public.platform_eve_retention_list_expired_notifications(integer);
--   DROP FUNCTION IF EXISTS public.platform_eve_retention_expire_notification(uuid);
--   DROP FUNCTION IF EXISTS public.platform_eve_retention_list_expired_manifests(integer);
--   DROP FUNCTION IF EXISTS public.platform_eve_retention_expire_manifest(uuid);
--   DROP FUNCTION IF EXISTS public.read_eve_governance_for_worker();
--   DROP FUNCTION IF EXISTS public.record_eve_governance_decision_for_worker(jsonb);
--   DROP FUNCTION IF EXISTS public.read_eve_notification_worker_context(uuid);
--   DROP FUNCTION IF EXISTS public.list_due_eve_engineering_monitors(timestamptz, integer);
--   DROP FUNCTION IF EXISTS public.claim_eve_engineering_monitor_for_worker(uuid, text, timestamptz, integer);
--   DROP FUNCTION IF EXISTS public.release_eve_engineering_monitor_lease_for_worker(uuid, text, uuid, timestamptz, text, text);
--   DROP FUNCTION IF EXISTS public.start_eve_engineering_monitor_run_for_worker(uuid, text, uuid, text, bigint, timestamptz);
--   DROP FUNCTION IF EXISTS public.finish_eve_engineering_monitor_run_for_worker(uuid, text, integer, timestamptz, text);
--   DROP FUNCTION IF EXISTS public.record_eve_engineering_finding_outcome_for_worker(uuid, jsonb);
--   DROP FUNCTION IF EXISTS platform.set_eve_kill_switch(uuid, text, boolean, bigint, uuid, text);
--   DROP FUNCTION IF EXISTS platform.read_eve_governance_view(uuid);
--   DROP FUNCTION IF EXISTS platform.attest_eve_launch_runtime(uuid, uuid, jsonb);
--   DROP FUNCTION IF EXISTS platform.create_eve_model_policy_draft(uuid, jsonb, text, uuid);
--   DROP FUNCTION IF EXISTS platform.evaluate_eve_model_policy_draft(uuid, uuid, text, text, jsonb, uuid);
--   DROP FUNCTION IF EXISTS platform.activate_eve_model_policy(uuid, uuid, uuid, uuid);
--   DROP FUNCTION IF EXISTS platform.rollback_eve_model_policy(uuid, uuid, uuid);
--   DROP FUNCTION IF EXISTS platform.apply_eve_model_budget_override(uuid, uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text, uuid);
--   DROP FUNCTION IF EXISTS platform.eve_retention_list_expired_artifacts(integer);
--   DROP FUNCTION IF EXISTS platform.eve_retention_claim_artifact(uuid);
--   DROP FUNCTION IF EXISTS platform.eve_retention_release_artifact(uuid, timestamptz);
--   DROP FUNCTION IF EXISTS platform.eve_retention_finalize_artifact(uuid);
--   DROP FUNCTION IF EXISTS platform.eve_retention_list_expired_records(integer);
--   DROP FUNCTION IF EXISTS platform.eve_retention_expire_audit_event(uuid);
--   DROP FUNCTION IF EXISTS platform.eve_retention_expire_run_summary(uuid);
--   DROP FUNCTION IF EXISTS platform.eve_retention_expire_unowned(integer);
--   DROP FUNCTION IF EXISTS platform.eve_retention_list_expired_notifications(integer);
--   DROP FUNCTION IF EXISTS platform.eve_retention_expire_notification(uuid);
--   DROP FUNCTION IF EXISTS platform.eve_retention_list_expired_manifests(integer);
--   DROP FUNCTION IF EXISTS platform.eve_retention_expire_manifest(uuid);
--   SET LOCAL ROLE tenant_guard;
--   DROP FUNCTION IF EXISTS tenant_guard.create_eve_admin_memory_entry(uuid, text, text, text, text, text, uuid);
--   DROP FUNCTION IF EXISTS tenant_guard.update_eve_admin_memory_entry(uuid, uuid, bigint, text, text, text, uuid);
--   DROP FUNCTION IF EXISTS tenant_guard.delete_eve_admin_memory_entry(uuid, uuid, bigint, uuid);
--   DROP FUNCTION IF EXISTS tenant_guard.set_eve_admin_memory_auto_save_setting(uuid, text, boolean, uuid);
--   DROP FUNCTION IF EXISTS tenant_guard.consult_eve_policy_for_session(uuid, text, text, uuid, uuid, uuid);
--   DROP FUNCTION IF EXISTS tenant_guard.consult_eve_runtime_budget_for_session(uuid, text, text, uuid, uuid, text);
--   DROP FUNCTION IF EXISTS tenant_guard.request_eve_policy_approval_for_session(uuid, text, text, uuid);
--   DROP FUNCTION IF EXISTS tenant_guard.decide_eve_policy_approval_for_session(uuid, uuid, boolean, text, uuid);
--   DROP FUNCTION IF EXISTS tenant_guard.append_eve_audit_event_for_session(uuid, jsonb);
--   DROP FUNCTION IF EXISTS tenant_guard.read_eve_governance_snapshot_for_session(uuid);
--   DROP FUNCTION IF EXISTS tenant_guard.read_eve_approval_policy_catalog_for_session(uuid);
--   DROP FUNCTION IF EXISTS tenant_guard.read_eve_retention_categories_for_session(uuid);
--   DROP FUNCTION IF EXISTS tenant_guard.record_eve_governance_decision_for_session(uuid, jsonb);
--   DROP FUNCTION IF EXISTS tenant_guard.read_eve_model_policy_catalog(uuid, integer);
--   DROP FUNCTION IF EXISTS tenant_guard.read_eve_model_policy_by_id(uuid, uuid);
--   DROP FUNCTION IF EXISTS tenant_guard.create_eve_model_policy_draft_for_session(uuid, jsonb, text, uuid);
--   DROP FUNCTION IF EXISTS tenant_guard.evaluate_eve_model_policy_draft_for_session(uuid, uuid, text, text, jsonb, uuid);
--   DROP FUNCTION IF EXISTS tenant_guard.activate_eve_model_policy_for_session(uuid, uuid, uuid, uuid);
--   DROP FUNCTION IF EXISTS tenant_guard.rollback_eve_model_policy_for_session(uuid, uuid, uuid);
--   DROP FUNCTION IF EXISTS tenant_guard.apply_eve_model_budget_override_for_session(uuid, uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text, uuid);
--   DROP FUNCTION IF EXISTS tenant_guard.claim_eve_session_ownership_for_session(uuid, text, text);
--   DROP FUNCTION IF EXISTS tenant_guard.assert_eve_session_ownership_for_session(uuid, text);
--   DROP FUNCTION IF EXISTS tenant_guard.append_eve_shared_context_claim_for_session(uuid, jsonb, jsonb);
--   DROP FUNCTION IF EXISTS tenant_guard.resolve_eve_shared_context_conflict_for_session(uuid, jsonb);
--   DROP FUNCTION IF EXISTS tenant_guard.read_eve_notification_worker_context(uuid, uuid);
--   DROP FUNCTION IF EXISTS tenant_guard.claim_eve_engineering_monitor_for_worker(uuid, text, timestamptz, integer);
--   DROP FUNCTION IF EXISTS tenant_guard.release_eve_engineering_monitor_lease_for_worker(uuid, text, uuid, timestamptz, text, text);
--   DROP FUNCTION IF EXISTS tenant_guard.start_eve_engineering_monitor_run_for_worker(uuid, text, uuid, text, bigint, timestamptz);
--   DROP FUNCTION IF EXISTS tenant_guard.finish_eve_engineering_monitor_run_for_worker(uuid, uuid, text, integer, timestamptz, text);
--   DROP FUNCTION IF EXISTS tenant_guard.record_eve_engineering_finding_outcome_for_worker(uuid, uuid, jsonb);
--   RESET ROLE;
--   DROP FUNCTION IF EXISTS private.eve_assert_tenant_admin_under_lock(uuid, uuid, uuid);
--   DROP FUNCTION IF EXISTS private.eve_operator_active_member_profile(uuid, uuid);
--   DROP FUNCTION IF EXISTS private.eve_session_is_owned_by_other(text, uuid);
--   DROP FUNCTION IF EXISTS private.eve_consult_approval_budget_for_guard(uuid, uuid, text, text, text, uuid, uuid, uuid);
--   DROP FUNCTION IF EXISTS private.eve_model_policy_mutate(text, uuid, uuid, text, jsonb);
--   DROP FUNCTION IF EXISTS private.eve_evaluate_model_policy_document(jsonb);
--   DROP FUNCTION IF EXISTS private.eve_model_policy_catalog(integer);
--   DROP FUNCTION IF EXISTS private.eve_model_policy_by_id(uuid);
--   DROP FUNCTION IF EXISTS private.eve_approval_policy_catalog();
--   DROP FUNCTION IF EXISTS private.eve_retention_categories_catalog();
--   DROP FUNCTION IF EXISTS private.eve_action_policy_entry(text);
--   DROP FUNCTION IF EXISTS private.eve_admin_memory_has_exclusion(text);
--   DROP FUNCTION IF EXISTS private.eve_lock_governance_snapshot();
--   DROP FUNCTION IF EXISTS private.eve_governance_snapshot();
--   DROP FUNCTION IF EXISTS private.eve_actor_profile_id(uuid);
--   REVOKE SELECT, INSERT, UPDATE ON TABLE public.eve_admin_memory_entries FROM tenant_guard;
--   REVOKE INSERT ON TABLE public.eve_admin_memory_history FROM tenant_guard;
--   REVOKE SELECT, INSERT, UPDATE ON TABLE public.eve_admin_memory_settings FROM tenant_guard;
--   REVOKE SELECT, INSERT, UPDATE ON TABLE public.eve_action_approvals FROM tenant_guard;
--   REVOKE SELECT, INSERT, UPDATE ON TABLE public.eve_budget_usage_windows FROM tenant_guard;
--   REVOKE SELECT ON TABLE public.eve_ai_settings_grants FROM tenant_guard;
--   REVOKE SELECT, INSERT, UPDATE (session_id) ON TABLE public.eve_session_ownership FROM tenant_guard;
--   REVOKE SELECT, INSERT ON TABLE public.eve_shared_context_claims FROM tenant_guard;
--   REVOKE SELECT, INSERT, UPDATE (id) ON TABLE public.eve_shared_context_conflicts FROM tenant_guard;
--   REVOKE INSERT ON TABLE public.eve_shared_context_resolutions FROM tenant_guard;
--   REVOKE SELECT, UPDATE ON TABLE public.eve_engineering_monitor_configs FROM tenant_guard;
--   REVOKE SELECT, INSERT, UPDATE ON TABLE public.eve_engineering_monitor_runs FROM tenant_guard;
--   REVOKE UPDATE (downstream_outcome) ON TABLE public.eve_engineering_findings FROM tenant_guard;
--   REVOKE SELECT (destination_key, dedupe_window_seconds, max_attempts, retry_base_seconds, policy_version, created_at, updated_at) ON TABLE public.eve_notification_channel_configs FROM tenant_guard;
--   REVOKE SELECT (run_id, actor_id, actor_profile_id, actor_role, identity_mode, initiator_type, initiator_id, policy_id, policy_status, governance_state_version, action, target, result, tool_name, subagent_name, model_role, evidence_summary, change_summary, decision_summary, debug_metadata, redaction_version), INSERT (id, run_id, subagent_name) ON TABLE public.eve_audit_events FROM tenant_guard;
--   REVOKE SELECT (action, target, governance_decision, decision_reason, status, state_version, accountable_trigger, summary, updated_at), INSERT (id, action, target, governance_decision, decision_reason, status, state_version, initiated_by_profile_id, accountable_trigger, summary, updated_at, tenant_id), UPDATE (action, target, governance_decision, decision_reason, status, state_version, accountable_trigger, summary, updated_at) ON TABLE public.eve_run_summaries FROM tenant_guard;
--   REVOKE INSERT (id, actor_id, identity_mode, session_id) ON TABLE public.eve_policy_decisions FROM tenant_guard;
--   REVOKE SELECT ON TABLE
--     public.eve_action_approvals,
--     public.eve_admin_memory_entries, public.eve_admin_memory_history,
--     public.eve_admin_memory_settings, public.eve_ai_settings_grants,
--     public.eve_audit_events,
--     public.eve_budget_emergency_overrides, public.eve_budget_usage_windows,
--     public.eve_engineering_findings, public.eve_engineering_monitor_configs,
--     public.eve_engineering_monitor_runs,
--     public.eve_launch_manifests, public.eve_launch_permission_grants,
--     public.eve_launch_records, public.eve_launch_reviews,
--     public.eve_model_policies,
--     public.eve_notification_attempts, public.eve_notification_channel_configs,
--     public.eve_notification_recipient_configs, public.eve_notification_records,
--     public.eve_policy_decisions,
--     public.eve_replay_artifacts,
--     public.eve_retention_holds, public.eve_retention_lifecycle_events,
--     public.eve_run_summaries, public.eve_session_ownership,
--     public.eve_shared_context_claims, public.eve_shared_context_conflicts,
--     public.eve_shared_context_resolutions
--     FROM authenticated;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_action_approvals;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_admin_memory_entries;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_admin_memory_history;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_admin_memory_settings;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_ai_settings_grants;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_audit_events;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_budget_emergency_overrides;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_budget_usage_windows;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_engineering_findings;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_engineering_monitor_configs;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_engineering_monitor_runs;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_launch_manifests;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_launch_permission_grants;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_launch_records;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_launch_reviews;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_model_policies;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_notification_attempts;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_notification_channel_configs;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_notification_recipient_configs;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_notification_records;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_policy_decisions;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_replay_artifacts;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_retention_holds;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_retention_lifecycle_events;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_run_summaries;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_session_ownership;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_shared_context_claims;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_shared_context_conflicts;
--   DROP POLICY IF EXISTS eve_admin_select ON public.eve_shared_context_resolutions;
--   DROP POLICY IF EXISTS tenant_guard_isolation ON public.eve_action_approvals;
--   DROP POLICY IF EXISTS tenant_guard_isolation ON public.eve_admin_memory_entries;
--   DROP POLICY IF EXISTS tenant_guard_isolation ON public.eve_admin_memory_history;
--   DROP POLICY IF EXISTS tenant_guard_isolation ON public.eve_admin_memory_settings;
--   DROP POLICY IF EXISTS tenant_guard_isolation ON public.eve_ai_settings_grants;
--   DROP POLICY IF EXISTS tenant_guard_isolation ON public.eve_budget_usage_windows;
--   DROP POLICY IF EXISTS tenant_guard_isolation ON public.eve_engineering_monitor_configs;
--   DROP POLICY IF EXISTS tenant_guard_isolation ON public.eve_engineering_monitor_runs;
--   DROP POLICY IF EXISTS tenant_guard_isolation ON public.eve_launch_permission_grants;
--   DROP POLICY IF EXISTS tenant_guard_isolation ON public.eve_launch_reviews;
--   DROP POLICY IF EXISTS tenant_guard_isolation ON public.eve_model_policies;
--   DROP POLICY IF EXISTS tenant_guard_isolation ON public.eve_session_ownership;
--   DROP POLICY IF EXISTS tenant_guard_isolation ON public.eve_shared_context_claims;
--   DROP POLICY IF EXISTS tenant_guard_isolation ON public.eve_shared_context_conflicts;
--   DROP POLICY IF EXISTS tenant_guard_isolation ON public.eve_shared_context_resolutions;
--   CREATE OR REPLACE FUNCTION private.derive_eve_run_summary_tenant()
--   RETURNS TRIGGER
--   LANGUAGE plpgsql
--   VOLATILE
--   PARALLEL UNSAFE
--   SECURITY DEFINER
--   SET search_path = ''
--   AS $down_fn$
--   DECLARE
--     v_tenant UUID;
--   BEGIN
--     IF TG_OP = 'UPDATE'
--        AND OLD.tenant_id IS NOT NULL
--        AND NOT (NEW.initiated_by_profile_id IS NOT NULL
--                 AND NEW.initiated_by_profile_id IS DISTINCT FROM OLD.initiated_by_profile_id) THEN
--       NEW.tenant_id := OLD.tenant_id;
--       RETURN NEW;
--     END IF;
--     IF NEW.initiated_by_profile_id IS NOT NULL THEN
--       SELECT p.tenant_id INTO v_tenant
--         FROM public.profiles AS p
--        WHERE p.id = NEW.initiated_by_profile_id;
--     ELSE
--       SELECT r.tenant_id INTO v_tenant
--         FROM public.eve_engineering_monitor_runs AS r
--        WHERE r.id = NEW.id;
--     END IF;
--     IF TG_OP = 'UPDATE'
--        AND OLD.tenant_id IS NOT NULL
--        AND (v_tenant IS NULL
--             OR (v_tenant <> OLD.tenant_id
--                 AND EXISTS (
--                   SELECT 1
--                     FROM public.eve_retention_holds AS h
--                    WHERE h.tenant_id = OLD.tenant_id
--                      AND h.status = 'active'
--                      AND ((h.scope_type = 'run_summary'
--                            AND h.target_id IN (OLD.id::TEXT, NEW.id::TEXT))
--                        OR (h.scope_type = 'category'
--                            AND h.target_id IN (OLD.retention_category, NEW.retention_category)))
--                 ))) THEN
--       v_tenant := OLD.tenant_id;
--     END IF;
--     NEW.tenant_id := v_tenant;
--     RETURN NEW;
--   END;
--   $down_fn$;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ============================================================================
-- 1. WP5 unblocker: derive eve_run_summaries.tenant_id from authz.memberships
--    instead of profiles.tenant_id (keeping hold & non-downgrade guarantees).
-- ============================================================================
CREATE OR REPLACE FUNCTION private.derive_eve_run_summary_tenant()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.tenant_id IS NOT NULL
     AND NOT (NEW.initiated_by_profile_id IS NOT NULL
              AND NEW.initiated_by_profile_id IS DISTINCT FROM OLD.initiated_by_profile_id) THEN
    NEW.tenant_id := OLD.tenant_id;
    RETURN NEW;
  END IF;

  IF NEW.initiated_by_profile_id IS NOT NULL THEN
    SELECT m.tenant_id INTO v_tenant
      FROM public.profiles AS p
      JOIN authz.memberships AS m
        ON m.user_id = p.user_id
       AND m.is_active
       AND m.revoked_at IS NULL
     WHERE p.id = NEW.initiated_by_profile_id
     ORDER BY
       (NEW.tenant_id IS NOT NULL AND m.tenant_id = NEW.tenant_id) DESC,
       (m.role = 'staff' AND m.is_tenant_admin) DESC,
       (m.role = 'staff') DESC,
       m.created_at ASC,
       m.tenant_id ASC
     LIMIT 1;
  ELSE
    SELECT r.tenant_id INTO v_tenant
      FROM public.eve_engineering_monitor_runs AS r
     WHERE r.id = NEW.id;
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD.tenant_id IS NOT NULL
     AND (v_tenant IS NULL
          OR (v_tenant <> OLD.tenant_id
              AND EXISTS (
                SELECT 1
                  FROM public.eve_retention_holds AS h
                 WHERE h.tenant_id = OLD.tenant_id
                   AND h.status = 'active'
                   AND ((h.scope_type = 'run_summary'
                         AND h.target_id IN (OLD.id::TEXT, NEW.id::TEXT))
                     OR (h.scope_type = 'category'
                         AND h.target_id IN (OLD.retention_category, NEW.retention_category)))
              ))) THEN
    v_tenant := OLD.tenant_id;
  END IF;

  NEW.tenant_id := v_tenant;
  RETURN NEW;
END;
$$;

-- ============================================================================
-- 2. RLS policies (tenant_guard_isolation on 15 newly-guarded tables + explicit
--    authenticated SELECT policies and SELECT grants on Eve tables).
-- ============================================================================
DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY[
    'eve_action_approvals',
    'eve_admin_memory_entries',
    'eve_admin_memory_history',
    'eve_admin_memory_settings',
    'eve_ai_settings_grants',
    'eve_budget_usage_windows',
    'eve_engineering_monitor_configs',
    'eve_engineering_monitor_runs',
    'eve_launch_permission_grants',
    'eve_launch_reviews',
    'eve_model_policies',
    'eve_session_ownership',
    'eve_shared_context_claims',
    'eve_shared_context_conflicts',
    'eve_shared_context_resolutions'
  ] LOOP
    EXECUTE pg_catalog.format(
      'CREATE POLICY tenant_guard_isolation ON public.%I FOR ALL TO tenant_guard '
      'USING (tenant_id = (SELECT tenant_guard.current_tenant_id())) '
      'WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()))',
      v_tbl
    );
  END LOOP;

  FOREACH v_tbl IN ARRAY ARRAY[
    'eve_action_approvals',
    'eve_ai_settings_grants',
    'eve_audit_events',
    'eve_budget_emergency_overrides',
    'eve_budget_usage_windows',
    'eve_engineering_findings',
    'eve_engineering_monitor_configs',
    'eve_engineering_monitor_runs',
    'eve_launch_manifests',
    'eve_launch_permission_grants',
    'eve_launch_records',
    'eve_launch_reviews',
    'eve_model_policies',
    'eve_notification_attempts',
    'eve_notification_channel_configs',
    'eve_notification_recipient_configs',
    'eve_notification_records',
    'eve_policy_decisions',
    'eve_retention_holds',
    'eve_retention_lifecycle_events',
    'eve_run_summaries',
    'eve_shared_context_claims',
    'eve_shared_context_conflicts',
    'eve_shared_context_resolutions'
  ] LOOP
    EXECUTE pg_catalog.format('GRANT SELECT ON TABLE public.%I TO authenticated', v_tbl);
    EXECUTE pg_catalog.format(
      'CREATE POLICY eve_admin_select ON public.%I FOR SELECT TO authenticated '
      'USING (tenant_id = (SELECT authz.current_tenant_id()) '
      'AND (SELECT authz.assignment_holds(''eve.manage''::text)))',
      v_tbl
    );
  END LOOP;

  FOREACH v_tbl IN ARRAY ARRAY[
    'eve_admin_memory_entries',
    'eve_admin_memory_history',
    'eve_admin_memory_settings',
    'eve_replay_artifacts',
    'eve_session_ownership'
  ] LOOP
    EXECUTE pg_catalog.format('GRANT SELECT ON TABLE public.%I TO authenticated', v_tbl);
    EXECUTE pg_catalog.format(
      'CREATE POLICY eve_admin_select ON public.%I FOR SELECT TO authenticated '
      'USING (tenant_id = (SELECT authz.current_tenant_id()) '
      'AND (SELECT authz.assignment_holds(''eve.manage''::text)) '
      'AND (owner_profile_id IN (SELECT authz.caller_profile_ids())))',
      v_tbl
    );
  END LOOP;
END;
$$;

-- ============================================================================
-- 3. Minimal tenant_guard table privileges (every table backed by
--    tenant_guard_isolation policy).
-- ============================================================================
GRANT SELECT, INSERT, UPDATE ON TABLE public.eve_admin_memory_entries TO tenant_guard;
GRANT INSERT ON TABLE public.eve_admin_memory_history TO tenant_guard;
GRANT SELECT, INSERT, UPDATE ON TABLE public.eve_admin_memory_settings TO tenant_guard;
GRANT SELECT, INSERT, UPDATE ON TABLE public.eve_action_approvals TO tenant_guard;
GRANT SELECT, INSERT, UPDATE ON TABLE public.eve_budget_usage_windows TO tenant_guard;
GRANT INSERT (id, actor_id, identity_mode, session_id)
  ON TABLE public.eve_policy_decisions TO tenant_guard;
GRANT SELECT (
  run_id, actor_id, actor_profile_id, actor_role, identity_mode,
  initiator_type, initiator_id, policy_id, policy_status,
  governance_state_version, action, target, result, tool_name,
  subagent_name, model_role, evidence_summary, change_summary,
  decision_summary, debug_metadata, redaction_version
),
  INSERT (id, run_id, subagent_name)
  ON TABLE public.eve_audit_events TO tenant_guard;
GRANT SELECT (
  action, target, governance_decision, decision_reason, status,
  state_version, accountable_trigger, summary, updated_at
),
  INSERT (
    id, action, target, governance_decision, decision_reason, status,
    state_version, initiated_by_profile_id, accountable_trigger, summary,
    updated_at, tenant_id
  ),
  UPDATE (
    action, target, governance_decision, decision_reason, status,
    state_version, accountable_trigger, summary, updated_at
  )
  ON TABLE public.eve_run_summaries TO tenant_guard;
GRANT SELECT ON TABLE public.eve_ai_settings_grants TO tenant_guard;
GRANT SELECT, INSERT, UPDATE (session_id) ON TABLE public.eve_session_ownership TO tenant_guard;
GRANT SELECT, INSERT ON TABLE public.eve_shared_context_claims TO tenant_guard;
GRANT SELECT, INSERT, UPDATE (id) ON TABLE public.eve_shared_context_conflicts TO tenant_guard;
GRANT INSERT ON TABLE public.eve_shared_context_resolutions TO tenant_guard;
GRANT SELECT (
  destination_key, dedupe_window_seconds, max_attempts, retry_base_seconds,
  policy_version, created_at, updated_at
) ON TABLE public.eve_notification_channel_configs TO tenant_guard;
GRANT SELECT, UPDATE ON TABLE public.eve_engineering_monitor_configs TO tenant_guard;
GRANT SELECT, INSERT, UPDATE ON TABLE public.eve_engineering_monitor_runs TO tenant_guard;
GRANT UPDATE (downstream_outcome) ON TABLE public.eve_engineering_findings TO tenant_guard;

-- ============================================================================
-- 4. Private postgres-owned helpers (no profiles.tenant_id reads).
-- ============================================================================
CREATE FUNCTION private.eve_actor_profile_id(p_user_id UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p.id
    FROM public.profiles AS p
   WHERE p.user_id = p_user_id OR (p.user_id IS NULL AND p.id = p_user_id)
   ORDER BY (p.user_id IS NOT DISTINCT FROM p_user_id) DESC, p.id ASC
   LIMIT 1;
$$;

ALTER FUNCTION private.eve_actor_profile_id(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_actor_profile_id(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_actor_profile_id(UUID) TO tenant_guard;

CREATE FUNCTION private.eve_assert_tenant_admin_under_lock(
  p_tenant_id UUID,
  p_assignment_id UUID,
  p_user_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ok BOOLEAN;
  v_profile UUID;
BEGIN
  PERFORM private.share_lock_tenant(p_tenant_id);

  SELECT EXISTS (
    SELECT 1
      FROM authz.memberships AS m
     WHERE m.id = p_assignment_id
       AND m.tenant_id = p_tenant_id
       AND m.user_id = p_user_id
       AND m.role = 'staff'
       AND m.is_active
       AND m.revoked_at IS NULL
       AND m.is_tenant_admin
     FOR SHARE
  ) INTO v_ok;

  IF NOT COALESCE(v_ok, FALSE) THEN
    RAISE EXCEPTION 'eve: tenant administrator authority could not be verified under lock'
      USING ERRCODE = '42501';
  END IF;

  v_profile := private.eve_actor_profile_id(p_user_id);
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'eve: actor profile not found'
      USING ERRCODE = '42501';
  END IF;

  RETURN v_profile;
END;
$$;

ALTER FUNCTION private.eve_assert_tenant_admin_under_lock(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_assert_tenant_admin_under_lock(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_assert_tenant_admin_under_lock(UUID, UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.eve_operator_active_member_profile(
  p_tenant_id UUID,
  p_operator UUID
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ok BOOLEAN;
  v_profile UUID;
BEGIN
  IF p_tenant_id IS NULL OR p_operator IS NULL THEN
    RAISE EXCEPTION 'platform: tenant context is required'
      USING ERRCODE = '42501';
  END IF;

  PERFORM private.share_lock_tenant(p_tenant_id);

  SELECT EXISTS (
    SELECT 1
      FROM authz.memberships AS m
     WHERE m.tenant_id = p_tenant_id
       AND m.user_id = p_operator
       AND m.is_active
       AND m.revoked_at IS NULL
     FOR SHARE
  ) INTO v_ok;

  IF NOT COALESCE(v_ok, FALSE) THEN
    RAISE EXCEPTION 'platform: operator holds no active membership in this organization'
      USING ERRCODE = '42501';
  END IF;

  v_profile := private.eve_actor_profile_id(p_operator);
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'platform: operator profile not found'
      USING ERRCODE = '42501';
  END IF;

  RETURN v_profile;
END;
$$;

ALTER FUNCTION private.eve_operator_active_member_profile(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_operator_active_member_profile(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.eve_governance_snapshot()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.to_jsonb(g)
    FROM public.eve_governance_state AS g
   WHERE g.id = 'global';
$$;

ALTER FUNCTION private.eve_governance_snapshot() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_governance_snapshot() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_governance_snapshot() TO tenant_guard;

CREATE FUNCTION private.eve_lock_governance_snapshot()
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.to_jsonb(g)
    FROM public.eve_governance_state AS g
   WHERE g.id = 'global'
   FOR SHARE;
$$;

ALTER FUNCTION private.eve_lock_governance_snapshot() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_lock_governance_snapshot() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_lock_governance_snapshot() TO tenant_guard;

CREATE FUNCTION private.eve_admin_memory_has_exclusion(p_value TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.contains_eve_admin_memory_exclusion(p_value);
$$;

ALTER FUNCTION private.eve_admin_memory_has_exclusion(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_admin_memory_has_exclusion(TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_admin_memory_has_exclusion(TEXT) TO tenant_guard;

CREATE FUNCTION private.eve_action_policy_entry(p_action_id TEXT)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'action', pg_catalog.to_jsonb(c),
    'approval_policy', pg_catalog.to_jsonb(ap),
    'budget', pg_catalog.to_jsonb(b)
  )
    FROM public.eve_action_policy_catalog AS c
    LEFT JOIN public.eve_approval_policies AS ap
      ON ap.trust_zone = c.trust_zone
    LEFT JOIN public.eve_operational_budgets AS b
      ON b.scope_type = c.budget_scope_type
     AND b.scope_id = c.budget_scope_id
   WHERE c.action_id = p_action_id
     AND c.is_active;
$$;

ALTER FUNCTION private.eve_action_policy_entry(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_action_policy_entry(TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_action_policy_entry(TEXT) TO tenant_guard;

CREATE FUNCTION private.eve_model_policy_catalog(p_limit INTEGER)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'active_policy', (
      SELECT pg_catalog.to_jsonb(a)
        FROM (
          SELECT id, scope_type, tenant_id, version, status, previous_policy_id,
                 policy, policy_hash, eval_status, eval_summary, evaluated_at,
                 activated_at, created_by_profile_id, created_at, updated_at
            FROM public.eve_model_policies
           WHERE scope_type = 'platform'
             AND tenant_id IS NULL
             AND status = 'active'
           ORDER BY version DESC
           LIMIT 1
        ) AS a
    ),
    'policies', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(p) ORDER BY p.version DESC)
        FROM (
          SELECT id, scope_type, tenant_id, version, status, previous_policy_id,
                 policy, policy_hash, eval_status, eval_summary, evaluated_at,
                 activated_at, created_by_profile_id, created_at, updated_at
            FROM public.eve_model_policies
           WHERE scope_type = 'platform'
             AND tenant_id IS NULL
           ORDER BY version DESC
           LIMIT LEAST(GREATEST(COALESCE(p_limit, 30), 1), 100)
        ) AS p
    ), '[]'::JSONB),
    'budget_overrides', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(o) ORDER BY o.expires_at ASC)
        FROM (
          SELECT id, policy_id, scope_type, scope_id,
                 additional_usd_micros, additional_input_tokens,
                 additional_output_tokens, additional_requests,
                 reason, expires_at, created_at
            FROM public.eve_model_budget_overrides
           WHERE expires_at > pg_catalog.now()
           ORDER BY expires_at ASC
        ) AS o
    ), '[]'::JSONB)
  );
$$;

ALTER FUNCTION private.eve_model_policy_catalog(INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_model_policy_catalog(INTEGER) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_model_policy_catalog(INTEGER) TO tenant_guard;

CREATE FUNCTION private.eve_model_policy_by_id(p_policy_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.to_jsonb(p)
    FROM (
      SELECT id, scope_type, tenant_id, version, status, previous_policy_id,
             policy, policy_hash, eval_status, eval_summary, evaluated_at,
             activated_at, created_by_profile_id, created_at, updated_at
        FROM public.eve_model_policies
       WHERE id = p_policy_id
         AND scope_type = 'platform'
         AND tenant_id IS NULL
       LIMIT 1
    ) AS p;
$$;

ALTER FUNCTION private.eve_model_policy_by_id(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_model_policy_by_id(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_model_policy_by_id(UUID) TO tenant_guard;

CREATE FUNCTION private.eve_approval_policy_catalog()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'action_catalog', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c) ORDER BY c.action_id)
        FROM (
          SELECT action_id, trust_zone, write_class, governance_domain,
                 budget_scope_type, budget_scope_id, request_cost,
                 usd_micros_cost, input_token_cost, output_token_cost
            FROM public.eve_action_policy_catalog
           WHERE is_active
           ORDER BY action_id
        ) AS c
    ), '[]'::JSONB),
    'approval_policies', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(ap) ORDER BY ap.trust_zone)
        FROM (
          SELECT trust_zone, operational_mode, updated_at
            FROM public.eve_approval_policies
           ORDER BY trust_zone
        ) AS ap
    ), '[]'::JSONB),
    'operational_budgets', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(b) ORDER BY b.scope_type, b.scope_id)
        FROM (
          SELECT id, scope_type, scope_id, max_requests, max_usd_micros,
                 max_input_tokens, max_output_tokens, window_seconds
            FROM public.eve_operational_budgets
           ORDER BY scope_type, scope_id
        ) AS b
    ), '[]'::JSONB)
  );
$$;

ALTER FUNCTION private.eve_approval_policy_catalog() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_approval_policy_catalog() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_approval_policy_catalog() TO tenant_guard;

CREATE FUNCTION private.eve_retention_categories_catalog()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
    pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c) ORDER BY c.category),
    '[]'::JSONB
  )
    FROM (
      SELECT category, retention_days, metadata_only, description
        FROM public.eve_retention_categories
       ORDER BY category
    ) AS c;
$$;

ALTER FUNCTION private.eve_retention_categories_catalog() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_retention_categories_catalog() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_retention_categories_catalog() TO tenant_guard;

CREATE FUNCTION private.eve_evaluate_model_policy_document(p_policy JSONB)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_now TEXT := pg_catalog.to_char(pg_catalog.now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_id_re CONSTANT TEXT := '^[a-z][a-z0-9._-]{0,99}$';
  v_schema_ok BOOLEAN := TRUE;
  v_roles JSONB;
  v_subs JSONB;
  v_role_name TEXT;
  v_role_obj JSONB;
  v_sub_name TEXT;
  v_sub_obj JSONB;
  v_fb JSONB;
  v_budget JSONB;
  v_gate JSONB;
  v_primary JSONB;
  v_key TEXT;
  v_val JSONB;
  v_num NUMERIC;
  v_role_count INTEGER := 0;
  v_named_roles BOOLEAN := FALSE;
  v_gateway_primary BOOLEAN := TRUE;
  v_direct_fallbacks_unique BOOLEAN := TRUE;
  v_subagent_fallbacks_exist BOOLEAN := TRUE;
  v_subagent_roles_exist BOOLEAN := TRUE;
  v_subagent_eval_gates BOOLEAN := TRUE;
  v_independent_judge BOOLEAN := FALSE;
  v_hard_limits BOOLEAN := TRUE;
  v_fb_total INTEGER;
  v_fb_distinct INTEGER;
  v_checks JSONB;
  v_status TEXT;
BEGIN
  IF p_policy IS NULL
     OR pg_catalog.jsonb_typeof(p_policy) <> 'object'
     OR ARRAY(SELECT k FROM pg_catalog.jsonb_object_keys(p_policy) AS k ORDER BY k)
        <> ARRAY['agentRole', 'judgeRole', 'reviewRole', 'roles', 'schemaVersion', 'scope', 'subagentOverrides']
     OR pg_catalog.jsonb_typeof(p_policy -> 'schemaVersion') <> 'number'
     OR (p_policy ->> 'schemaVersion')::NUMERIC <> 1
     OR pg_catalog.jsonb_typeof(p_policy -> 'scope') <> 'string'
     OR p_policy ->> 'scope' <> 'platform'
     OR pg_catalog.jsonb_typeof(p_policy -> 'agentRole') <> 'string'
     OR (p_policy ->> 'agentRole') !~ v_id_re
     OR pg_catalog.jsonb_typeof(p_policy -> 'reviewRole') <> 'string'
     OR (p_policy ->> 'reviewRole') !~ v_id_re
     OR pg_catalog.jsonb_typeof(p_policy -> 'judgeRole') <> 'string'
     OR (p_policy ->> 'judgeRole') !~ v_id_re
     OR pg_catalog.jsonb_typeof(p_policy -> 'roles') <> 'object'
     OR pg_catalog.jsonb_typeof(p_policy -> 'subagentOverrides') <> 'object' THEN
    v_schema_ok := FALSE;
  END IF;

  IF v_schema_ok THEN
    v_roles := p_policy -> 'roles';
    v_subs := p_policy -> 'subagentOverrides';

    FOR v_role_name, v_role_obj IN SELECT key, value FROM pg_catalog.jsonb_each(v_roles) LOOP
      v_role_count := v_role_count + 1;
      IF v_role_name !~ v_id_re
         OR pg_catalog.jsonb_typeof(v_role_obj) <> 'object'
         OR ARRAY(SELECT k FROM pg_catalog.jsonb_object_keys(v_role_obj) AS k ORDER BY k)
            <> ARRAY['budget', 'evalGate', 'fallbacks', 'primary', 'reasoning']
         OR pg_catalog.jsonb_typeof(v_role_obj -> 'reasoning') <> 'string'
         OR (v_role_obj ->> 'reasoning') NOT IN ('low', 'medium', 'high') THEN
        v_schema_ok := FALSE;
        EXIT;
      END IF;

      v_primary := v_role_obj -> 'primary';
      IF pg_catalog.jsonb_typeof(v_primary) <> 'object'
         OR ARRAY(SELECT k FROM pg_catalog.jsonb_object_keys(v_primary) AS k ORDER BY k)
            <> ARRAY['modelId', 'route']
         OR pg_catalog.jsonb_typeof(v_primary -> 'route') <> 'string'
         OR (v_primary ->> 'route') <> 'vercel_ai_gateway'
         OR pg_catalog.jsonb_typeof(v_primary -> 'modelId') <> 'string'
         OR pg_catalog.char_length(pg_catalog.btrim(v_primary ->> 'modelId')) NOT BETWEEN 1 AND 200 THEN
        v_schema_ok := FALSE;
        EXIT;
      END IF;

      v_budget := v_role_obj -> 'budget';
      IF pg_catalog.jsonb_typeof(v_budget) <> 'object'
         OR ARRAY(SELECT k FROM pg_catalog.jsonb_object_keys(v_budget) AS k ORDER BY k)
            <> ARRAY['maxInputTokens', 'maxOutputTokens', 'maxRequestsPerMinute', 'maxUsdMicros'] THEN
        v_schema_ok := FALSE;
        EXIT;
      END IF;
      FOR v_key, v_val IN SELECT key, value FROM pg_catalog.jsonb_each(v_budget) LOOP
        IF pg_catalog.jsonb_typeof(v_val) <> 'number' THEN
          v_schema_ok := FALSE;
          EXIT;
        END IF;
        v_num := (v_val::TEXT)::NUMERIC;
        IF v_num < 0 OR pg_catalog.trunc(v_num) <> v_num THEN
          v_schema_ok := FALSE;
          EXIT;
        END IF;
      END LOOP;
      IF NOT v_schema_ok THEN
        EXIT;
      END IF;

      v_gate := v_role_obj -> 'evalGate';
      IF pg_catalog.jsonb_typeof(v_gate) <> 'object'
         OR ARRAY(SELECT k FROM pg_catalog.jsonb_object_keys(v_gate) AS k ORDER BY k)
            <> ARRAY['minimumScoreBps', 'suiteId']
         OR pg_catalog.jsonb_typeof(v_gate -> 'suiteId') <> 'string'
         OR (v_gate ->> 'suiteId') !~ v_id_re
         OR pg_catalog.jsonb_typeof(v_gate -> 'minimumScoreBps') <> 'number' THEN
        v_schema_ok := FALSE;
        EXIT;
      END IF;
      v_num := ((v_gate -> 'minimumScoreBps')::TEXT)::NUMERIC;
      IF v_num < 0 OR v_num > 10000 OR pg_catalog.trunc(v_num) <> v_num THEN
        v_schema_ok := FALSE;
        EXIT;
      END IF;

      IF pg_catalog.jsonb_typeof(v_role_obj -> 'fallbacks') <> 'array'
         OR pg_catalog.jsonb_array_length(v_role_obj -> 'fallbacks') > 10 THEN
        v_schema_ok := FALSE;
        EXIT;
      END IF;
      FOR v_fb IN SELECT value FROM pg_catalog.jsonb_array_elements(v_role_obj -> 'fallbacks') LOOP
        IF pg_catalog.jsonb_typeof(v_fb) <> 'object'
           OR ARRAY(SELECT k FROM pg_catalog.jsonb_object_keys(v_fb) AS k ORDER BY k)
              <> ARRAY['enabled', 'modelId', 'providerId', 'route']
           OR pg_catalog.jsonb_typeof(v_fb -> 'enabled') <> 'boolean'
           OR pg_catalog.jsonb_typeof(v_fb -> 'route') <> 'string'
           OR (v_fb ->> 'route') <> 'direct_provider'
           OR pg_catalog.jsonb_typeof(v_fb -> 'providerId') <> 'string'
           OR (v_fb ->> 'providerId') !~ v_id_re
           OR pg_catalog.jsonb_typeof(v_fb -> 'modelId') <> 'string'
           OR pg_catalog.char_length(pg_catalog.btrim(v_fb ->> 'modelId')) NOT BETWEEN 1 AND 200 THEN
          v_schema_ok := FALSE;
          EXIT;
        END IF;
      END LOOP;
      IF NOT v_schema_ok THEN
        EXIT;
      END IF;

      SELECT pg_catalog.count(*)::INTEGER, pg_catalog.count(DISTINCT f ->> 'providerId')::INTEGER
        INTO v_fb_total, v_fb_distinct
        FROM pg_catalog.jsonb_array_elements(v_role_obj -> 'fallbacks') AS f;
      IF v_fb_total <> v_fb_distinct THEN
        v_direct_fallbacks_unique := FALSE;
      END IF;
    END LOOP;
  END IF;

  IF v_schema_ok THEN
    FOR v_sub_name, v_sub_obj IN SELECT key, value FROM pg_catalog.jsonb_each(v_subs) LOOP
      IF v_sub_name !~ v_id_re
         OR pg_catalog.jsonb_typeof(v_sub_obj) <> 'object'
         OR NOT (v_sub_obj ? 'role')
         OR pg_catalog.jsonb_typeof(v_sub_obj -> 'role') <> 'string'
         OR (v_sub_obj ->> 'role') !~ v_id_re THEN
        v_schema_ok := FALSE;
        EXIT;
      END IF;
      FOR v_key IN SELECT k FROM pg_catalog.jsonb_object_keys(v_sub_obj) AS k LOOP
        IF v_key NOT IN ('budget', 'evalGate', 'fallbackProviderId', 'reasoning', 'role') THEN
          v_schema_ok := FALSE;
          EXIT;
        END IF;
      END LOOP;
      IF NOT v_schema_ok THEN
        EXIT;
      END IF;

      IF v_sub_obj ? 'reasoning'
         AND (pg_catalog.jsonb_typeof(v_sub_obj -> 'reasoning') <> 'string'
              OR (v_sub_obj ->> 'reasoning') NOT IN ('low', 'medium', 'high')) THEN
        v_schema_ok := FALSE;
        EXIT;
      END IF;
      IF v_sub_obj ? 'fallbackProviderId'
         AND (pg_catalog.jsonb_typeof(v_sub_obj -> 'fallbackProviderId') <> 'string'
              OR (v_sub_obj ->> 'fallbackProviderId') !~ v_id_re) THEN
        v_schema_ok := FALSE;
        EXIT;
      END IF;
      IF v_sub_obj ? 'evalGate' THEN
        v_gate := v_sub_obj -> 'evalGate';
        IF pg_catalog.jsonb_typeof(v_gate) <> 'object'
           OR ARRAY(SELECT k FROM pg_catalog.jsonb_object_keys(v_gate) AS k ORDER BY k)
              <> ARRAY['minimumScoreBps', 'suiteId']
           OR pg_catalog.jsonb_typeof(v_gate -> 'suiteId') <> 'string'
           OR (v_gate ->> 'suiteId') !~ v_id_re
           OR pg_catalog.jsonb_typeof(v_gate -> 'minimumScoreBps') <> 'number' THEN
          v_schema_ok := FALSE;
          EXIT;
        END IF;
        v_num := ((v_gate -> 'minimumScoreBps')::TEXT)::NUMERIC;
        IF v_num < 0 OR v_num > 10000 OR pg_catalog.trunc(v_num) <> v_num THEN
          v_schema_ok := FALSE;
          EXIT;
        END IF;
      END IF;
      IF v_sub_obj ? 'budget' THEN
        v_budget := v_sub_obj -> 'budget';
        IF pg_catalog.jsonb_typeof(v_budget) <> 'object'
           OR NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_object_keys(v_budget)) THEN
          v_schema_ok := FALSE;
          EXIT;
        END IF;
        FOR v_key, v_val IN SELECT key, value FROM pg_catalog.jsonb_each(v_budget) LOOP
          IF v_key NOT IN ('maxInputTokens', 'maxOutputTokens', 'maxRequestsPerMinute', 'maxUsdMicros')
             OR pg_catalog.jsonb_typeof(v_val) <> 'number' THEN
            v_schema_ok := FALSE;
            EXIT;
          END IF;
          v_num := (v_val::TEXT)::NUMERIC;
          IF v_num < 0 OR pg_catalog.trunc(v_num) <> v_num THEN
            v_schema_ok := FALSE;
            EXIT;
          END IF;
        END LOOP;
        IF NOT v_schema_ok THEN
          EXIT;
        END IF;
      END IF;

      IF NOT (v_roles ? (v_sub_obj ->> 'role')) THEN
        v_subagent_roles_exist := FALSE;
      END IF;
      IF COALESCE(
        v_sub_obj -> 'evalGate' ->> 'suiteId',
        v_roles -> (v_sub_obj ->> 'role') -> 'evalGate' ->> 'suiteId',
        ''
      ) = '' THEN
        v_subagent_eval_gates := FALSE;
      END IF;
      IF v_sub_obj ? 'fallbackProviderId' THEN
        IF NOT EXISTS (
          SELECT 1
            FROM pg_catalog.jsonb_array_elements(
              COALESCE(v_roles -> (v_sub_obj ->> 'role') -> 'fallbacks', '[]'::JSONB)
            ) AS fb
           WHERE fb ->> 'providerId' = v_sub_obj ->> 'fallbackProviderId'
             AND COALESCE((fb ->> 'enabled')::BOOLEAN, FALSE) IS TRUE
        ) THEN
          v_subagent_fallbacks_exist := FALSE;
        END IF;
      END IF;
    END LOOP;
  END IF;

  IF NOT v_schema_ok THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'failed',
      'evaluatedAt', v_now,
      'checks', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'id', 'schema',
          'passed', FALSE,
          'message', 'Policy does not satisfy the versioned model-policy schema.'
        )
      )
    );
  END IF;

  v_named_roles := v_role_count >= 3
    AND (v_roles ? (p_policy ->> 'agentRole'))
    AND (v_roles ? (p_policy ->> 'reviewRole'))
    AND (v_roles ? (p_policy ->> 'judgeRole'));
  v_independent_judge := (p_policy ->> 'judgeRole') <> (p_policy ->> 'agentRole');

  v_checks := pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'id', 'named_roles',
      'passed', v_named_roles,
      'message', 'Agent, review, and judge resolve through named policy roles.'
    ),
    pg_catalog.jsonb_build_object(
      'id', 'gateway_primary',
      'passed', v_gateway_primary,
      'message', 'Every named role keeps Vercel AI Gateway as its primary route.'
    ),
    pg_catalog.jsonb_build_object(
      'id', 'controlled_fallbacks',
      'passed', v_direct_fallbacks_unique AND v_subagent_fallbacks_exist,
      'message', 'Direct providers are unique, explicit, non-primary fallbacks.'
    ),
    pg_catalog.jsonb_build_object(
      'id', 'subagent_roles',
      'passed', v_subagent_roles_exist AND v_subagent_eval_gates,
      'message', 'Every subagent override references a declared role and resolves an eval gate.'
    ),
    pg_catalog.jsonb_build_object(
      'id', 'independent_judge',
      'passed', v_independent_judge,
      'message', 'The judge role is configured independently from the agent role.'
    ),
    pg_catalog.jsonb_build_object(
      'id', 'hard_limits',
      'passed', v_hard_limits,
      'message', 'Every role carries explicit hard spend, token, and rate limits.'
    )
  );

  v_status := CASE
    WHEN v_named_roles
     AND v_gateway_primary
     AND v_direct_fallbacks_unique
     AND v_subagent_fallbacks_exist
     AND v_subagent_roles_exist
     AND v_subagent_eval_gates
     AND v_independent_judge
     AND v_hard_limits
    THEN 'passed'
    ELSE 'failed'
  END;

  RETURN pg_catalog.jsonb_build_object(
    'status', v_status,
    'evaluatedAt', v_now,
    'checks', v_checks
  );
END;
$$;

ALTER FUNCTION private.eve_evaluate_model_policy_document(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_evaluate_model_policy_document(JSONB) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.eve_model_policy_mutate(
  p_operation TEXT,
  p_tenant_id UUID,
  p_actor_profile_id UUID,
  p_actor_role TEXT,
  p_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id TEXT := p_actor_profile_id::TEXT;
  v_audit_id UUID := (p_payload ->> 'audit_id')::UUID;
  v_uuid UUID;
  v_bool BOOLEAN;
  v_policy_doc JSONB;
  v_eval JSONB;
BEGIN
  IF p_operation = 'draft' THEN
    v_uuid := public.create_eve_model_policy_draft(
      p_payload -> 'policy',
      p_payload ->> 'policy_hash',
      v_audit_id,
      v_actor_id,
      p_actor_profile_id,
      p_actor_role,
      p_tenant_id,
      'authenticated_admin',
      v_actor_id
    );
    RETURN pg_catalog.jsonb_build_object('id', v_uuid);
  ELSIF p_operation = 'evaluate' THEN
    SELECT m.policy
      INTO v_policy_doc
      FROM public.eve_model_policies AS m
     WHERE m.id = (p_payload ->> 'policy_id')::UUID;
    IF FOUND THEN
      v_eval := private.eve_evaluate_model_policy_document(v_policy_doc);
    ELSE
      v_eval := pg_catalog.jsonb_build_object(
        'status', 'failed',
        'checks', '[]'::JSONB
      );
    END IF;
    v_bool := public.evaluate_eve_model_policy_draft(
      (p_payload ->> 'policy_id')::UUID,
      p_payload ->> 'policy_hash',
      v_eval ->> 'status',
      v_eval,
      v_audit_id,
      v_actor_id,
      p_actor_profile_id,
      p_actor_role,
      p_tenant_id,
      'authenticated_admin',
      v_actor_id
    );
    RETURN pg_catalog.jsonb_build_object('ok', v_bool);
  ELSIF p_operation = 'activate' THEN
    v_bool := public.activate_eve_model_policy(
      (p_payload ->> 'policy_id')::UUID,
      NULLIF(p_payload ->> 'expected_active_policy_id', '')::UUID,
      v_audit_id,
      v_actor_id,
      p_actor_profile_id,
      p_actor_role,
      p_tenant_id,
      'authenticated_admin',
      v_actor_id
    );
    RETURN pg_catalog.jsonb_build_object('ok', v_bool);
  ELSIF p_operation = 'rollback' THEN
    v_bool := public.rollback_eve_model_policy(
      (p_payload ->> 'expected_active_policy_id')::UUID,
      v_audit_id,
      v_actor_id,
      p_actor_profile_id,
      p_actor_role,
      p_tenant_id,
      'authenticated_admin',
      v_actor_id
    );
    RETURN pg_catalog.jsonb_build_object('ok', v_bool);
  ELSIF p_operation = 'budget_override' THEN
    v_uuid := public.apply_eve_model_budget_override(
      (p_payload ->> 'override_id')::UUID,
      (p_payload ->> 'policy_id')::UUID,
      p_payload ->> 'scope_type',
      p_payload ->> 'scope_id',
      (p_payload ->> 'additional_usd_micros')::BIGINT,
      (p_payload ->> 'additional_input_tokens')::BIGINT,
      (p_payload ->> 'additional_output_tokens')::BIGINT,
      (p_payload ->> 'additional_requests')::BIGINT,
      (p_payload ->> 'expires_at')::TIMESTAMPTZ,
      p_payload ->> 'reason',
      v_audit_id,
      v_actor_id,
      p_actor_profile_id,
      p_actor_role,
      p_tenant_id,
      'authenticated_admin',
      v_actor_id
    );
    RETURN pg_catalog.jsonb_build_object('id', v_uuid);
  END IF;

  RAISE EXCEPTION 'invalid_eve_model_policy_operation' USING ERRCODE = '22023';
END;
$$;

ALTER FUNCTION private.eve_model_policy_mutate(TEXT, UUID, UUID, TEXT, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_model_policy_mutate(TEXT, UUID, UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_model_policy_mutate(TEXT, UUID, UUID, TEXT, JSONB) TO tenant_guard;

CREATE FUNCTION private.eve_consult_approval_budget_for_guard(
  p_tenant_id UUID,
  p_actor_profile_id UUID,
  p_actor_role TEXT,
  p_action_id TEXT,
  p_target_key TEXT,
  p_approval_id UUID,
  p_decision_id UUID,
  p_audit_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.consult_eve_approval_budget_policy(
    p_action_id,
    p_target_key,
    p_approval_id,
    p_decision_id,
    p_audit_id,
    p_actor_profile_id::TEXT,
    p_actor_profile_id,
    p_actor_role,
    p_tenant_id,
    'authenticated_admin',
    p_actor_profile_id::TEXT
  );
$$;

ALTER FUNCTION private.eve_consult_approval_budget_for_guard(UUID, UUID, TEXT, TEXT, TEXT, UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_consult_approval_budget_for_guard(UUID, UUID, TEXT, TEXT, TEXT, UUID, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_consult_approval_budget_for_guard(UUID, UUID, TEXT, TEXT, TEXT, UUID, UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.eve_session_is_owned_by_other(
  p_session_id TEXT,
  p_tenant_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.eve_session_ownership AS o
     WHERE o.session_id = p_session_id
       AND o.tenant_id <> p_tenant_id
  );
$$;

ALTER FUNCTION private.eve_session_is_owned_by_other(TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_session_is_owned_by_other(TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_session_is_owned_by_other(TEXT, UUID) TO tenant_guard;

-- ============================================================================
-- 5. tenant_guard human commands (authenticated ONLY; opening with
--    tenant_guard.begin_human_command(p_tenant_id, 'eve.manage')).
-- 6. tenant_guard worker commands (service_role ONLY; opening with
--    tenant_guard.enter(p_tenant_id)).
-- ============================================================================
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- 5.1 Admin memory commands
CREATE FUNCTION tenant_guard.create_eve_admin_memory_entry(
  p_tenant_id UUID,
  p_scope_type TEXT,
  p_category TEXT,
  p_title TEXT,
  p_content TEXT,
  p_source TEXT,
  p_audit_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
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
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

CREATE FUNCTION tenant_guard.update_eve_admin_memory_entry(
  p_tenant_id UUID,
  p_entry_id UUID,
  p_expected_version BIGINT,
  p_category TEXT,
  p_title TEXT,
  p_content TEXT,
  p_audit_id UUID
)
RETURNS BIGINT
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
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
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

CREATE FUNCTION tenant_guard.delete_eve_admin_memory_entry(
  p_tenant_id UUID,
  p_entry_id UUID,
  p_expected_version BIGINT,
  p_audit_id UUID
)
RETURNS BIGINT
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_entry public.eve_admin_memory_entries%ROWTYPE;
  v_next_version BIGINT;
  v_governance JSONB;
  v_audit_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

CREATE FUNCTION tenant_guard.set_eve_admin_memory_auto_save_setting(
  p_tenant_id UUID,
  p_category TEXT,
  p_enabled BOOLEAN,
  p_audit_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_governance JSONB;
  v_audit_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

-- 5.2 Approval & budget commands
CREATE FUNCTION tenant_guard.consult_eve_policy_for_session(
  p_tenant_id UUID,
  p_action_id TEXT,
  p_target_key TEXT,
  p_approval_id UUID,
  p_decision_id UUID,
  p_audit_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

CREATE FUNCTION tenant_guard.consult_eve_runtime_budget_for_session(
  p_tenant_id UUID,
  p_action_id TEXT,
  p_target_key TEXT,
  p_decision_id UUID,
  p_audit_id UUID,
  p_session_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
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
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

CREATE FUNCTION tenant_guard.request_eve_policy_approval_for_session(
  p_tenant_id UUID,
  p_action_id TEXT,
  p_target_key TEXT,
  p_audit_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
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
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

CREATE FUNCTION tenant_guard.decide_eve_policy_approval_for_session(
  p_tenant_id UUID,
  p_approval_id UUID,
  p_approved BOOLEAN,
  p_reason TEXT,
  p_audit_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_approval public.eve_action_approvals%ROWTYPE;
  v_entry JSONB;
  v_action JSONB;
  v_governance JSONB;
  v_audit_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

-- 5.3 Audit & governance snapshot commands
CREATE FUNCTION tenant_guard.append_eve_audit_event_for_session(
  p_tenant_id UUID,
  p_event JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_id UUID;
  v_governance JSONB;
  v_row public.eve_audit_events%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

CREATE FUNCTION tenant_guard.read_eve_governance_snapshot_for_session(
  p_tenant_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
  RETURN private.eve_governance_snapshot();
END;
$$;

CREATE FUNCTION tenant_guard.read_eve_approval_policy_catalog_for_session(
  p_tenant_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
  RETURN private.eve_approval_policy_catalog();
END;
$$;

CREATE FUNCTION tenant_guard.read_eve_retention_categories_for_session(
  p_tenant_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
  RETURN private.eve_retention_categories_catalog();
END;
$$;

CREATE FUNCTION tenant_guard.record_eve_governance_decision_for_session(
  p_tenant_id UUID,
  p_record JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

-- 5.4 Model policy commands (tenant-admin with explicit ai.settings.manage grant)
CREATE FUNCTION tenant_guard.read_eve_model_policy_catalog(
  p_tenant_id UUID,
  p_limit INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
  RETURN private.eve_model_policy_catalog(p_limit);
END;
$$;

CREATE FUNCTION tenant_guard.read_eve_model_policy_by_id(
  p_tenant_id UUID,
  p_policy_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
  RETURN private.eve_model_policy_by_id(p_policy_id);
END;
$$;

CREATE FUNCTION tenant_guard.create_eve_model_policy_draft_for_session(
  p_tenant_id UUID,
  p_policy JSONB,
  p_policy_hash TEXT,
  p_audit_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_has_grant BOOLEAN;
  v_res JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

CREATE FUNCTION tenant_guard.evaluate_eve_model_policy_draft_for_session(
  p_tenant_id UUID,
  p_policy_id UUID,
  p_policy_hash TEXT,
  p_eval_status TEXT,
  p_eval_summary JSONB,
  p_audit_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_has_grant BOOLEAN;
  v_res JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

CREATE FUNCTION tenant_guard.activate_eve_model_policy_for_session(
  p_tenant_id UUID,
  p_policy_id UUID,
  p_expected_active_policy_id UUID,
  p_audit_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_has_grant BOOLEAN;
  v_res JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

CREATE FUNCTION tenant_guard.rollback_eve_model_policy_for_session(
  p_tenant_id UUID,
  p_expected_active_policy_id UUID,
  p_audit_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_has_grant BOOLEAN;
  v_res JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

CREATE FUNCTION tenant_guard.apply_eve_model_budget_override_for_session(
  p_tenant_id UUID,
  p_override_id UUID,
  p_policy_id UUID,
  p_scope_type TEXT,
  p_scope_id TEXT,
  p_additional_usd_micros BIGINT,
  p_additional_input_tokens BIGINT,
  p_additional_output_tokens BIGINT,
  p_additional_requests BIGINT,
  p_expires_at TIMESTAMPTZ,
  p_reason TEXT,
  p_audit_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_has_grant BOOLEAN;
  v_res JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

-- 5.5 Session ownership commands
CREATE FUNCTION tenant_guard.claim_eve_session_ownership_for_session(
  p_tenant_id UUID,
  p_session_id TEXT,
  p_initiator_type TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_session_id TEXT;
  v_initiator_type TEXT;
  v_existing public.eve_session_ownership%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

CREATE FUNCTION tenant_guard.assert_eve_session_ownership_for_session(
  p_tenant_id UUID,
  p_session_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_session_id TEXT;
  v_existing public.eve_session_ownership%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

-- 5.6 Shared context commands
CREATE FUNCTION tenant_guard.append_eve_shared_context_claim_for_session(
  p_tenant_id UUID,
  p_claim JSONB,
  p_conflict JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_claim_id UUID;
  v_root TEXT;
  v_related UUID[];
  v_conflict_id UUID;
  v_conflict_claims UUID[];
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

CREATE FUNCTION tenant_guard.resolve_eve_shared_context_conflict_for_session(
  p_tenant_id UUID,
  p_resolution JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_conflict_id UUID;
  v_resolution_id UUID;
  v_selected UUID[];
  v_conflict_claims UUID[];
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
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
$$;

-- 6.1 Worker commands (service_role ONLY)
CREATE FUNCTION tenant_guard.read_eve_notification_worker_context(
  p_tenant_id UUID,
  p_notification_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_channel TEXT;
  v_config JSONB;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT r.channel INTO v_channel
    FROM public.eve_notification_records AS r
   WHERE r.id = p_notification_id;

  IF v_channel IS NULL THEN
    RAISE EXCEPTION 'read_eve_notification_worker_context: notification not found'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_catalog.to_jsonb(c) INTO v_config
    FROM public.eve_notification_channel_configs AS c
   WHERE c.channel = v_channel;

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'notification_id', p_notification_id,
    'governance', private.eve_governance_snapshot(),
    'channel', v_channel,
    'channel_config', v_config
  );
END;
$$;

CREATE FUNCTION tenant_guard.claim_eve_engineering_monitor_for_worker(
  p_tenant_id UUID,
  p_monitor_id TEXT,
  p_now TIMESTAMPTZ,
  p_lease_seconds INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_next_lease UUID;
  v_row public.eve_engineering_monitor_configs%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 900 THEN
    RAISE EXCEPTION 'invalid_eve_engineering_monitor_lease' USING ERRCODE = '22023';
  END IF;

  SELECT c.* INTO v_row
    FROM public.eve_engineering_monitor_configs AS c
   WHERE c.id = p_monitor_id
     AND c.enabled
     AND NOT c.paused
     AND c.next_run_at <= p_now
     AND (c.lease_expires_at IS NULL OR c.lease_expires_at <= p_now)
   FOR UPDATE SKIP LOCKED;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_next_lease := pg_catalog.gen_random_uuid();

  UPDATE public.eve_engineering_monitor_configs
     SET lease_token = v_next_lease,
         lease_expires_at = p_now + pg_catalog.make_interval(secs => p_lease_seconds),
         updated_at = pg_catalog.now()
   WHERE id = p_monitor_id
  RETURNING * INTO v_row;

  RETURN pg_catalog.to_jsonb(v_row);
END;
$$;

CREATE FUNCTION tenant_guard.release_eve_engineering_monitor_lease_for_worker(
  p_tenant_id UUID,
  p_monitor_id TEXT,
  p_lease_token UUID,
  p_next_run_at TIMESTAMPTZ,
  p_checkpoint TEXT,
  p_error_summary TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  UPDATE public.eve_engineering_monitor_configs
     SET checkpoint = p_checkpoint,
         next_run_at = p_next_run_at,
         last_run_at = pg_catalog.now(),
         last_error_summary = pg_catalog.left(p_error_summary, 500),
         lease_token = NULL,
         lease_expires_at = NULL,
         updated_at = pg_catalog.now()
   WHERE id = p_monitor_id
     AND lease_token = p_lease_token;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'stale_eve_engineering_monitor_lease' USING ERRCODE = '40001';
  END IF;

  RETURN TRUE;
END;
$$;

CREATE FUNCTION tenant_guard.start_eve_engineering_monitor_run_for_worker(
  p_tenant_id UUID,
  p_monitor_id TEXT,
  p_run_id UUID,
  p_session_id TEXT,
  p_policy_version BIGINT,
  p_started_at TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  INSERT INTO public.eve_engineering_monitor_runs (
    id, tenant_id, monitor_id, session_id, policy_version, status, started_at
  ) VALUES (
    p_run_id, tenant_guard.current_tenant_id(), p_monitor_id, p_session_id,
    p_policy_version, 'running', p_started_at
  );

  RETURN TRUE;
END;
$$;

CREATE FUNCTION tenant_guard.finish_eve_engineering_monitor_run_for_worker(
  p_tenant_id UUID,
  p_run_id UUID,
  p_status TEXT,
  p_finding_count INTEGER,
  p_completed_at TIMESTAMPTZ,
  p_reason TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  UPDATE public.eve_engineering_monitor_runs
     SET status = p_status,
         finding_count = p_finding_count,
         completed_at = p_completed_at,
         reason = p_reason
   WHERE id = p_run_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'finish_eve_engineering_monitor_run_for_worker: run not found'
      USING ERRCODE = '42501';
  END IF;

  RETURN TRUE;
END;
$$;

CREATE FUNCTION tenant_guard.record_eve_engineering_finding_outcome_for_worker(
  p_tenant_id UUID,
  p_finding_id UUID,
  p_outcome JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  UPDATE public.eve_engineering_findings
     SET downstream_outcome = p_outcome,
         updated_at = pg_catalog.now()
   WHERE id = p_finding_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'record_eve_engineering_finding_outcome_for_worker: finding not found'
      USING ERRCODE = '42501';
  END IF;

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.create_eve_admin_memory_entry(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, UUID),
  tenant_guard.update_eve_admin_memory_entry(UUID, UUID, BIGINT, TEXT, TEXT, TEXT, UUID),
  tenant_guard.delete_eve_admin_memory_entry(UUID, UUID, BIGINT, UUID),
  tenant_guard.set_eve_admin_memory_auto_save_setting(UUID, TEXT, BOOLEAN, UUID),
  tenant_guard.consult_eve_policy_for_session(UUID, TEXT, TEXT, UUID, UUID, UUID),
  tenant_guard.consult_eve_runtime_budget_for_session(UUID, TEXT, TEXT, UUID, UUID, TEXT),
  tenant_guard.request_eve_policy_approval_for_session(UUID, TEXT, TEXT, UUID),
  tenant_guard.decide_eve_policy_approval_for_session(UUID, UUID, BOOLEAN, TEXT, UUID),
  tenant_guard.append_eve_audit_event_for_session(UUID, JSONB),
  tenant_guard.read_eve_governance_snapshot_for_session(UUID),
  tenant_guard.read_eve_approval_policy_catalog_for_session(UUID),
  tenant_guard.read_eve_retention_categories_for_session(UUID),
  tenant_guard.record_eve_governance_decision_for_session(UUID, JSONB),
  tenant_guard.read_eve_model_policy_catalog(UUID, INTEGER),
  tenant_guard.read_eve_model_policy_by_id(UUID, UUID),
  tenant_guard.create_eve_model_policy_draft_for_session(UUID, JSONB, TEXT, UUID),
  tenant_guard.evaluate_eve_model_policy_draft_for_session(UUID, UUID, TEXT, TEXT, JSONB, UUID),
  tenant_guard.activate_eve_model_policy_for_session(UUID, UUID, UUID, UUID),
  tenant_guard.rollback_eve_model_policy_for_session(UUID, UUID, UUID),
  tenant_guard.apply_eve_model_budget_override_for_session(UUID, UUID, UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID),
  tenant_guard.claim_eve_session_ownership_for_session(UUID, TEXT, TEXT),
  tenant_guard.assert_eve_session_ownership_for_session(UUID, TEXT),
  tenant_guard.append_eve_shared_context_claim_for_session(UUID, JSONB, JSONB),
  tenant_guard.resolve_eve_shared_context_conflict_for_session(UUID, JSONB),
  tenant_guard.read_eve_notification_worker_context(UUID, UUID),
  tenant_guard.claim_eve_engineering_monitor_for_worker(UUID, TEXT, TIMESTAMPTZ, INTEGER),
  tenant_guard.release_eve_engineering_monitor_lease_for_worker(UUID, TEXT, UUID, TIMESTAMPTZ, TEXT, TEXT),
  tenant_guard.start_eve_engineering_monitor_run_for_worker(UUID, TEXT, UUID, TEXT, BIGINT, TIMESTAMPTZ),
  tenant_guard.finish_eve_engineering_monitor_run_for_worker(UUID, UUID, TEXT, INTEGER, TIMESTAMPTZ, TEXT),
  tenant_guard.record_eve_engineering_finding_outcome_for_worker(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  tenant_guard.create_eve_admin_memory_entry(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, UUID),
  tenant_guard.update_eve_admin_memory_entry(UUID, UUID, BIGINT, TEXT, TEXT, TEXT, UUID),
  tenant_guard.delete_eve_admin_memory_entry(UUID, UUID, BIGINT, UUID),
  tenant_guard.set_eve_admin_memory_auto_save_setting(UUID, TEXT, BOOLEAN, UUID),
  tenant_guard.consult_eve_policy_for_session(UUID, TEXT, TEXT, UUID, UUID, UUID),
  tenant_guard.consult_eve_runtime_budget_for_session(UUID, TEXT, TEXT, UUID, UUID, TEXT),
  tenant_guard.request_eve_policy_approval_for_session(UUID, TEXT, TEXT, UUID),
  tenant_guard.decide_eve_policy_approval_for_session(UUID, UUID, BOOLEAN, TEXT, UUID),
  tenant_guard.append_eve_audit_event_for_session(UUID, JSONB),
  tenant_guard.read_eve_governance_snapshot_for_session(UUID),
  tenant_guard.read_eve_approval_policy_catalog_for_session(UUID),
  tenant_guard.read_eve_retention_categories_for_session(UUID),
  tenant_guard.record_eve_governance_decision_for_session(UUID, JSONB),
  tenant_guard.read_eve_model_policy_catalog(UUID, INTEGER),
  tenant_guard.read_eve_model_policy_by_id(UUID, UUID),
  tenant_guard.create_eve_model_policy_draft_for_session(UUID, JSONB, TEXT, UUID),
  tenant_guard.evaluate_eve_model_policy_draft_for_session(UUID, UUID, TEXT, TEXT, JSONB, UUID),
  tenant_guard.activate_eve_model_policy_for_session(UUID, UUID, UUID, UUID),
  tenant_guard.rollback_eve_model_policy_for_session(UUID, UUID, UUID),
  tenant_guard.apply_eve_model_budget_override_for_session(UUID, UUID, UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID),
  tenant_guard.claim_eve_session_ownership_for_session(UUID, TEXT, TEXT),
  tenant_guard.assert_eve_session_ownership_for_session(UUID, TEXT),
  tenant_guard.append_eve_shared_context_claim_for_session(UUID, JSONB, JSONB),
  tenant_guard.resolve_eve_shared_context_conflict_for_session(UUID, JSONB)
  TO authenticated;

GRANT EXECUTE ON FUNCTION
  tenant_guard.read_eve_notification_worker_context(UUID, UUID),
  tenant_guard.claim_eve_engineering_monitor_for_worker(UUID, TEXT, TIMESTAMPTZ, INTEGER),
  tenant_guard.release_eve_engineering_monitor_lease_for_worker(UUID, TEXT, UUID, TIMESTAMPTZ, TEXT, TEXT),
  tenant_guard.start_eve_engineering_monitor_run_for_worker(UUID, TEXT, UUID, TEXT, BIGINT, TIMESTAMPTZ),
  tenant_guard.finish_eve_engineering_monitor_run_for_worker(UUID, UUID, TEXT, INTEGER, TIMESTAMPTZ, TEXT),
  tenant_guard.record_eve_engineering_finding_outcome_for_worker(UUID, UUID, JSONB)
  TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- ============================================================================
-- 7. platform.* commands (postgres-owned SECURITY DEFINER, opening with
--    v_operator UUID := platform.require_operator(), authenticated ONLY).
-- ============================================================================
CREATE FUNCTION platform.set_eve_kill_switch(
  p_tenant_id UUID,
  p_switch_key TEXT,
  p_enabled BOOLEAN,
  p_expected_state_version BIGINT,
  p_audit_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
BEGIN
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
$$;

CREATE FUNCTION platform.read_eve_governance_view(
  p_tenant_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_gov JSONB;
  v_runs JSONB;
  v_audit JSONB;
BEGIN
  v_profile := private.eve_operator_active_member_profile(p_tenant_id, v_operator);
  SELECT pg_catalog.to_jsonb(g) INTO v_gov
    FROM public.eve_governance_state AS g
   WHERE g.id = 'global';
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r) ORDER BY r.created_at DESC), '[]'::JSONB)
    INTO v_runs
    FROM (
      SELECT id, action, target, governance_decision, decision_reason, status,
             state_version, initiated_by_profile_id, accountable_trigger,
             summary, created_at, updated_at
        FROM public.eve_run_summaries
       WHERE tenant_id = p_tenant_id
       ORDER BY created_at DESC
       LIMIT 20
    ) AS r;
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(e) ORDER BY e.created_at DESC), '[]'::JSONB)
    INTO v_audit
    FROM (
      SELECT id, run_id, tenant_id, actor_id, actor_profile_id, actor_role,
             identity_mode, initiator_type, initiator_id, policy_id, policy_status,
             governance_state_version, action, target, result, tool_name,
             subagent_name, model_role, evidence_summary, change_summary,
             decision_summary, debug_metadata, redaction_version, created_at
        FROM public.eve_audit_events
       WHERE tenant_id = p_tenant_id
       ORDER BY created_at DESC
       LIMIT 20
    ) AS e;
  RETURN pg_catalog.jsonb_build_object(
    'governance', v_gov,
    'recentRuns', v_runs,
    'auditHistory', v_audit
  );
END;
$$;

CREATE FUNCTION platform.attest_eve_launch_runtime(
  p_tenant_id UUID,
  p_manifest_id UUID,
  p_target JSONB
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_id UUID;
BEGIN
  v_profile := private.eve_launch_operator_profile(p_tenant_id, v_operator);
  IF p_manifest_id IS NULL OR NOT private.eve_launch_value_ok('target', p_target) THEN
    RAISE EXCEPTION 'invalid_eve_launch_runtime_attestation' USING ERRCODE = '22023';
  END IF;
  INSERT INTO private.eve_launch_runtime_attestations (tenant_id, manifest_id, operator_id, target)
  VALUES (p_tenant_id, p_manifest_id, v_operator, p_target)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

CREATE FUNCTION platform.create_eve_model_policy_draft(
  p_tenant_id UUID,
  p_policy JSONB,
  p_policy_hash TEXT,
  p_audit_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_res JSONB;
BEGIN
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
$$;

CREATE FUNCTION platform.evaluate_eve_model_policy_draft(
  p_tenant_id UUID,
  p_policy_id UUID,
  p_policy_hash TEXT,
  p_eval_status TEXT,
  p_eval_summary JSONB,
  p_audit_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_res JSONB;
BEGIN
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
$$;

CREATE FUNCTION platform.activate_eve_model_policy(
  p_tenant_id UUID,
  p_policy_id UUID,
  p_expected_active_policy_id UUID,
  p_audit_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_res JSONB;
BEGIN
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
$$;

CREATE FUNCTION platform.rollback_eve_model_policy(
  p_tenant_id UUID,
  p_expected_active_policy_id UUID,
  p_audit_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_res JSONB;
BEGIN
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
$$;

CREATE FUNCTION platform.apply_eve_model_budget_override(
  p_tenant_id UUID,
  p_override_id UUID,
  p_policy_id UUID,
  p_scope_type TEXT,
  p_scope_id TEXT,
  p_additional_usd_micros BIGINT,
  p_additional_input_tokens BIGINT,
  p_additional_output_tokens BIGINT,
  p_additional_requests BIGINT,
  p_expires_at TIMESTAMPTZ,
  p_reason TEXT,
  p_audit_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_res JSONB;
BEGIN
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
$$;

-- 7.2 Operator retention expiry commands (platform.* with aal2 check)
CREATE FUNCTION platform.eve_retention_list_expired_artifacts(p_limit INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
BEGIN
  RETURN public.expired_eve_replay_artifacts(p_limit);
END;
$$;

CREATE FUNCTION platform.eve_retention_claim_artifact(p_artifact_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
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
$$;

CREATE FUNCTION platform.eve_retention_release_artifact(
  p_artifact_id UUID,
  p_deletion_started_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_tenant UUID;
  v_status TEXT;
  v_started_at TIMESTAMPTZ;
BEGIN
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
$$;

CREATE FUNCTION platform.eve_retention_finalize_artifact(p_artifact_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_tenant UUID;
  v_owner UUID;
  v_category TEXT;
  v_status TEXT;
  v_started_at TIMESTAMPTZ;
BEGIN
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
$$;

CREATE FUNCTION platform.eve_retention_list_expired_records(p_limit INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
BEGIN
  RETURN public.expired_eve_retention_records(p_limit);
END;
$$;

CREATE FUNCTION platform.eve_retention_expire_audit_event(p_audit_event_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_tenant UUID;
  v_lock_timeout TEXT;
  v_category TEXT;
  v_created_at TIMESTAMPTZ;
  v_expires_at TIMESTAMPTZ;
BEGIN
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
$$;

CREATE FUNCTION platform.eve_retention_expire_run_summary(p_run_summary_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_tenant UUID;
  v_lock_timeout TEXT;
  v_category TEXT;
  v_created_at TIMESTAMPTZ;
  v_expires_at TIMESTAMPTZ;
BEGIN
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
$$;

CREATE FUNCTION platform.eve_retention_expire_unowned(p_limit INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
BEGIN
  RETURN public.expire_eve_unowned_retention_records(p_limit);
END;
$$;

CREATE FUNCTION platform.eve_retention_list_expired_notifications(p_limit INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
BEGIN
  RETURN public.expired_eve_notification_records(p_limit);
END;
$$;

CREATE FUNCTION platform.eve_retention_expire_notification(p_notification_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_tenant UUID;
  v_record public.eve_notification_records;
  v_lock_timeout TEXT;
BEGIN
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
$$;

CREATE FUNCTION platform.eve_retention_list_expired_manifests(p_limit INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
BEGIN
  RETURN COALESCE(
    (
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r))
        FROM public.expired_eve_launch_manifests(p_limit) AS r
    ),
    '[]'::JSONB
  );
END;
$$;

CREATE FUNCTION platform.eve_retention_expire_manifest(p_manifest_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_tenant UUID;
  v_timeout TEXT;
  v_busy BOOLEAN := FALSE;
BEGIN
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
$$;

ALTER FUNCTION platform.set_eve_kill_switch(UUID, TEXT, BOOLEAN, BIGINT, UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION platform.read_eve_governance_view(UUID) OWNER TO postgres;
ALTER FUNCTION platform.attest_eve_launch_runtime(UUID, UUID, JSONB) OWNER TO postgres;
ALTER FUNCTION platform.create_eve_model_policy_draft(UUID, JSONB, TEXT, UUID) OWNER TO postgres;
ALTER FUNCTION platform.evaluate_eve_model_policy_draft(UUID, UUID, TEXT, TEXT, JSONB, UUID) OWNER TO postgres;
ALTER FUNCTION platform.activate_eve_model_policy(UUID, UUID, UUID, UUID) OWNER TO postgres;
ALTER FUNCTION platform.rollback_eve_model_policy(UUID, UUID, UUID) OWNER TO postgres;
ALTER FUNCTION platform.apply_eve_model_budget_override(UUID, UUID, UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID) OWNER TO postgres;
ALTER FUNCTION platform.eve_retention_list_expired_artifacts(INTEGER) OWNER TO postgres;
ALTER FUNCTION platform.eve_retention_claim_artifact(UUID) OWNER TO postgres;
ALTER FUNCTION platform.eve_retention_release_artifact(UUID, TIMESTAMPTZ) OWNER TO postgres;
ALTER FUNCTION platform.eve_retention_finalize_artifact(UUID) OWNER TO postgres;
ALTER FUNCTION platform.eve_retention_list_expired_records(INTEGER) OWNER TO postgres;
ALTER FUNCTION platform.eve_retention_expire_audit_event(UUID) OWNER TO postgres;
ALTER FUNCTION platform.eve_retention_expire_run_summary(UUID) OWNER TO postgres;
ALTER FUNCTION platform.eve_retention_expire_unowned(INTEGER) OWNER TO postgres;
ALTER FUNCTION platform.eve_retention_list_expired_notifications(INTEGER) OWNER TO postgres;
ALTER FUNCTION platform.eve_retention_expire_notification(UUID) OWNER TO postgres;
ALTER FUNCTION platform.eve_retention_list_expired_manifests(INTEGER) OWNER TO postgres;
ALTER FUNCTION platform.eve_retention_expire_manifest(UUID) OWNER TO postgres;

REVOKE ALL ON FUNCTION
  platform.set_eve_kill_switch(UUID, TEXT, BOOLEAN, BIGINT, UUID, TEXT),
  platform.read_eve_governance_view(UUID),
  platform.attest_eve_launch_runtime(UUID, UUID, JSONB),
  platform.create_eve_model_policy_draft(UUID, JSONB, TEXT, UUID),
  platform.evaluate_eve_model_policy_draft(UUID, UUID, TEXT, TEXT, JSONB, UUID),
  platform.activate_eve_model_policy(UUID, UUID, UUID, UUID),
  platform.rollback_eve_model_policy(UUID, UUID, UUID),
  platform.apply_eve_model_budget_override(UUID, UUID, UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID),
  platform.eve_retention_list_expired_artifacts(INTEGER),
  platform.eve_retention_claim_artifact(UUID),
  platform.eve_retention_release_artifact(UUID, TIMESTAMPTZ),
  platform.eve_retention_finalize_artifact(UUID),
  platform.eve_retention_list_expired_records(INTEGER),
  platform.eve_retention_expire_audit_event(UUID),
  platform.eve_retention_expire_run_summary(UUID),
  platform.eve_retention_expire_unowned(INTEGER),
  platform.eve_retention_list_expired_notifications(INTEGER),
  platform.eve_retention_expire_notification(UUID),
  platform.eve_retention_list_expired_manifests(INTEGER),
  platform.eve_retention_expire_manifest(UUID)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  platform.set_eve_kill_switch(UUID, TEXT, BOOLEAN, BIGINT, UUID, TEXT),
  platform.read_eve_governance_view(UUID),
  platform.attest_eve_launch_runtime(UUID, UUID, JSONB),
  platform.create_eve_model_policy_draft(UUID, JSONB, TEXT, UUID),
  platform.evaluate_eve_model_policy_draft(UUID, UUID, TEXT, TEXT, JSONB, UUID),
  platform.activate_eve_model_policy(UUID, UUID, UUID, UUID),
  platform.rollback_eve_model_policy(UUID, UUID, UUID),
  platform.apply_eve_model_budget_override(UUID, UUID, UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID),
  platform.eve_retention_list_expired_artifacts(INTEGER),
  platform.eve_retention_claim_artifact(UUID),
  platform.eve_retention_release_artifact(UUID, TIMESTAMPTZ),
  platform.eve_retention_finalize_artifact(UUID),
  platform.eve_retention_list_expired_records(INTEGER),
  platform.eve_retention_expire_audit_event(UUID),
  platform.eve_retention_expire_run_summary(UUID),
  platform.eve_retention_expire_unowned(INTEGER),
  platform.eve_retention_list_expired_notifications(INTEGER),
  platform.eve_retention_expire_notification(UUID),
  platform.eve_retention_list_expired_manifests(INTEGER),
  platform.eve_retention_expire_manifest(UUID)
  TO authenticated;

-- ============================================================================
-- 8. public.* SECURITY INVOKER wrappers (human, platform, and worker lanes).
-- ============================================================================

-- 8.1 Human wrappers (take p_tenant_id UUID directly; authenticated ONLY)
CREATE FUNCTION public.create_eve_admin_memory_entry(
  p_tenant_id UUID, p_scope_type TEXT, p_category TEXT, p_title TEXT, p_content TEXT, p_source TEXT, p_audit_id UUID
) RETURNS UUID LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.create_eve_admin_memory_entry(p_tenant_id, p_scope_type, p_category, p_title, p_content, p_source, p_audit_id);
$$;

CREATE FUNCTION public.update_eve_admin_memory_entry(
  p_tenant_id UUID, p_entry_id UUID, p_expected_version BIGINT, p_category TEXT, p_title TEXT, p_content TEXT, p_audit_id UUID
) RETURNS BIGINT LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.update_eve_admin_memory_entry(p_tenant_id, p_entry_id, p_expected_version, p_category, p_title, p_content, p_audit_id);
$$;

CREATE FUNCTION public.delete_eve_admin_memory_entry(
  p_tenant_id UUID, p_entry_id UUID, p_expected_version BIGINT, p_audit_id UUID
) RETURNS BIGINT LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.delete_eve_admin_memory_entry(p_tenant_id, p_entry_id, p_expected_version, p_audit_id);
$$;

CREATE FUNCTION public.set_eve_admin_memory_auto_save_setting(
  p_tenant_id UUID, p_category TEXT, p_enabled BOOLEAN, p_audit_id UUID
) RETURNS BOOLEAN LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.set_eve_admin_memory_auto_save_setting(p_tenant_id, p_category, p_enabled, p_audit_id);
$$;

CREATE FUNCTION public.consult_eve_policy_for_session(
  p_tenant_id UUID, p_action_id TEXT, p_target_key TEXT, p_approval_id UUID, p_decision_id UUID, p_audit_id UUID
) RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.consult_eve_policy_for_session(p_tenant_id, p_action_id, p_target_key, p_approval_id, p_decision_id, p_audit_id);
$$;

CREATE FUNCTION public.consult_eve_runtime_budget_for_session(
  p_tenant_id UUID, p_action_id TEXT, p_target_key TEXT, p_decision_id UUID, p_audit_id UUID, p_session_id TEXT
) RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.consult_eve_runtime_budget_for_session(p_tenant_id, p_action_id, p_target_key, p_decision_id, p_audit_id, p_session_id);
$$;

CREATE FUNCTION public.request_eve_policy_approval_for_session(
  p_tenant_id UUID, p_action_id TEXT, p_target_key TEXT, p_audit_id UUID
) RETURNS UUID LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.request_eve_policy_approval_for_session(p_tenant_id, p_action_id, p_target_key, p_audit_id);
$$;

CREATE FUNCTION public.decide_eve_policy_approval_for_session(
  p_tenant_id UUID, p_approval_id UUID, p_approved BOOLEAN, p_reason TEXT, p_audit_id UUID
) RETURNS BOOLEAN LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.decide_eve_policy_approval_for_session(p_tenant_id, p_approval_id, p_approved, p_reason, p_audit_id);
$$;

CREATE FUNCTION public.append_eve_audit_event_for_session(
  p_tenant_id UUID, p_event JSONB
) RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.append_eve_audit_event_for_session(p_tenant_id, p_event);
$$;

CREATE FUNCTION public.read_eve_governance_snapshot_for_session(
  p_tenant_id UUID
) RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.read_eve_governance_snapshot_for_session(p_tenant_id);
$$;

CREATE FUNCTION public.read_eve_approval_policy_catalog_for_session(
  p_tenant_id UUID
) RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.read_eve_approval_policy_catalog_for_session(p_tenant_id);
$$;

CREATE FUNCTION public.read_eve_retention_categories_for_session(
  p_tenant_id UUID
) RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.read_eve_retention_categories_for_session(p_tenant_id);
$$;

CREATE FUNCTION public.record_eve_governance_decision_for_session(
  p_tenant_id UUID, p_record JSONB
) RETURNS BOOLEAN LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.record_eve_governance_decision_for_session(p_tenant_id, p_record);
$$;

CREATE FUNCTION public.read_eve_model_policy_catalog(
  p_tenant_id UUID, p_limit INTEGER
) RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.read_eve_model_policy_catalog(p_tenant_id, p_limit);
$$;

CREATE FUNCTION public.read_eve_model_policy_by_id(
  p_tenant_id UUID, p_policy_id UUID
) RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.read_eve_model_policy_by_id(p_tenant_id, p_policy_id);
$$;

CREATE FUNCTION public.create_eve_model_policy_draft_for_session(
  p_tenant_id UUID, p_policy JSONB, p_policy_hash TEXT, p_audit_id UUID
) RETURNS UUID LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.create_eve_model_policy_draft_for_session(p_tenant_id, p_policy, p_policy_hash, p_audit_id);
$$;

CREATE FUNCTION public.evaluate_eve_model_policy_draft_for_session(
  p_tenant_id UUID, p_policy_id UUID, p_policy_hash TEXT, p_eval_status TEXT, p_eval_summary JSONB, p_audit_id UUID
) RETURNS BOOLEAN LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.evaluate_eve_model_policy_draft_for_session(p_tenant_id, p_policy_id, p_policy_hash, p_eval_status, p_eval_summary, p_audit_id);
$$;

CREATE FUNCTION public.activate_eve_model_policy_for_session(
  p_tenant_id UUID, p_policy_id UUID, p_expected_active_policy_id UUID, p_audit_id UUID
) RETURNS BOOLEAN LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.activate_eve_model_policy_for_session(p_tenant_id, p_policy_id, p_expected_active_policy_id, p_audit_id);
$$;

CREATE FUNCTION public.rollback_eve_model_policy_for_session(
  p_tenant_id UUID, p_expected_active_policy_id UUID, p_audit_id UUID
) RETURNS BOOLEAN LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.rollback_eve_model_policy_for_session(p_tenant_id, p_expected_active_policy_id, p_audit_id);
$$;

CREATE FUNCTION public.apply_eve_model_budget_override_for_session(
  p_tenant_id UUID, p_override_id UUID, p_policy_id UUID, p_scope_type TEXT, p_scope_id TEXT,
  p_additional_usd_micros BIGINT, p_additional_input_tokens BIGINT, p_additional_output_tokens BIGINT,
  p_additional_requests BIGINT, p_expires_at TIMESTAMPTZ, p_reason TEXT, p_audit_id UUID
) RETURNS UUID LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.apply_eve_model_budget_override_for_session(
    p_tenant_id, p_override_id, p_policy_id, p_scope_type, p_scope_id,
    p_additional_usd_micros, p_additional_input_tokens, p_additional_output_tokens,
    p_additional_requests, p_expires_at, p_reason, p_audit_id
  );
$$;

CREATE FUNCTION public.claim_eve_session_ownership_for_session(
  p_tenant_id UUID, p_session_id TEXT, p_initiator_type TEXT
) RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.claim_eve_session_ownership_for_session(p_tenant_id, p_session_id, p_initiator_type);
$$;

CREATE FUNCTION public.assert_eve_session_ownership_for_session(
  p_tenant_id UUID, p_session_id TEXT
) RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.assert_eve_session_ownership_for_session(p_tenant_id, p_session_id);
$$;

CREATE FUNCTION public.append_eve_shared_context_claim_for_session(
  p_tenant_id UUID, p_claim JSONB, p_conflict JSONB
) RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.append_eve_shared_context_claim_for_session(p_tenant_id, p_claim, p_conflict);
$$;

CREATE FUNCTION public.resolve_eve_shared_context_conflict_for_session(
  p_tenant_id UUID, p_resolution JSONB
) RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.resolve_eve_shared_context_conflict_for_session(p_tenant_id, p_resolution);
$$;

-- 8.2 Platform wrappers (authenticated ONLY)
CREATE FUNCTION public.set_eve_kill_switch_for_operator(
  p_tenant_id UUID, p_switch_key TEXT, p_enabled BOOLEAN, p_expected_state_version BIGINT, p_audit_id UUID, p_reason TEXT
) RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.set_eve_kill_switch(p_tenant_id, p_switch_key, p_enabled, p_expected_state_version, p_audit_id, p_reason);
$$;

CREATE FUNCTION public.read_eve_governance_view_for_operator(
  p_tenant_id UUID
) RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.read_eve_governance_view(p_tenant_id);
$$;

CREATE FUNCTION public.attest_eve_launch_runtime_for_operator(
  p_tenant_id UUID, p_manifest_id UUID, p_target JSONB
) RETURNS UUID LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.attest_eve_launch_runtime(p_tenant_id, p_manifest_id, p_target);
$$;

CREATE FUNCTION public.platform_create_eve_model_policy_draft(
  p_tenant_id UUID, p_policy JSONB, p_policy_hash TEXT, p_audit_id UUID
) RETURNS UUID LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.create_eve_model_policy_draft(p_tenant_id, p_policy, p_policy_hash, p_audit_id);
$$;

CREATE FUNCTION public.platform_evaluate_eve_model_policy_draft(
  p_tenant_id UUID, p_policy_id UUID, p_policy_hash TEXT, p_eval_status TEXT, p_eval_summary JSONB, p_audit_id UUID
) RETURNS BOOLEAN LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.evaluate_eve_model_policy_draft(p_tenant_id, p_policy_id, p_policy_hash, p_eval_status, p_eval_summary, p_audit_id);
$$;

CREATE FUNCTION public.platform_activate_eve_model_policy(
  p_tenant_id UUID, p_policy_id UUID, p_expected_active_policy_id UUID, p_audit_id UUID
) RETURNS BOOLEAN LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.activate_eve_model_policy(p_tenant_id, p_policy_id, p_expected_active_policy_id, p_audit_id);
$$;

CREATE FUNCTION public.platform_rollback_eve_model_policy(
  p_tenant_id UUID, p_expected_active_policy_id UUID, p_audit_id UUID
) RETURNS BOOLEAN LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.rollback_eve_model_policy(p_tenant_id, p_expected_active_policy_id, p_audit_id);
$$;

CREATE FUNCTION public.platform_apply_eve_model_budget_override(
  p_tenant_id UUID, p_override_id UUID, p_policy_id UUID, p_scope_type TEXT, p_scope_id TEXT,
  p_additional_usd_micros BIGINT, p_additional_input_tokens BIGINT, p_additional_output_tokens BIGINT,
  p_additional_requests BIGINT, p_expires_at TIMESTAMPTZ, p_reason TEXT, p_audit_id UUID
) RETURNS UUID LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.apply_eve_model_budget_override(
    p_tenant_id, p_override_id, p_policy_id, p_scope_type, p_scope_id,
    p_additional_usd_micros, p_additional_input_tokens, p_additional_output_tokens,
    p_additional_requests, p_expires_at, p_reason, p_audit_id
  );
$$;

CREATE FUNCTION public.platform_eve_retention_list_expired_artifacts(p_limit INTEGER)
RETURNS JSONB LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.eve_retention_list_expired_artifacts(p_limit);
$$;

CREATE FUNCTION public.platform_eve_retention_claim_artifact(p_artifact_id UUID)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.eve_retention_claim_artifact(p_artifact_id);
$$;

CREATE FUNCTION public.platform_eve_retention_release_artifact(p_artifact_id UUID, p_deletion_started_at TIMESTAMPTZ)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.eve_retention_release_artifact(p_artifact_id, p_deletion_started_at);
$$;

CREATE FUNCTION public.platform_eve_retention_finalize_artifact(p_artifact_id UUID)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.eve_retention_finalize_artifact(p_artifact_id);
$$;

CREATE FUNCTION public.platform_eve_retention_list_expired_records(p_limit INTEGER)
RETURNS JSONB LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.eve_retention_list_expired_records(p_limit);
$$;

CREATE FUNCTION public.platform_eve_retention_expire_audit_event(p_audit_event_id UUID)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.eve_retention_expire_audit_event(p_audit_event_id);
$$;

CREATE FUNCTION public.platform_eve_retention_expire_run_summary(p_run_summary_id UUID)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.eve_retention_expire_run_summary(p_run_summary_id);
$$;

CREATE FUNCTION public.platform_eve_retention_expire_unowned(p_limit INTEGER)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.eve_retention_expire_unowned(p_limit);
$$;

CREATE FUNCTION public.platform_eve_retention_list_expired_notifications(p_limit INTEGER)
RETURNS JSONB LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.eve_retention_list_expired_notifications(p_limit);
$$;

CREATE FUNCTION public.platform_eve_retention_expire_notification(p_notification_id UUID)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.eve_retention_expire_notification(p_notification_id);
$$;

CREATE FUNCTION public.platform_eve_retention_list_expired_manifests(p_limit INTEGER)
RETURNS JSONB LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.eve_retention_list_expired_manifests(p_limit);
$$;

CREATE FUNCTION public.platform_eve_retention_expire_manifest(p_manifest_id UUID)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.eve_retention_expire_manifest(p_manifest_id);
$$;

-- 8.3 Worker wrappers (service_role ONLY; anchor-derived, zero direct writes)
CREATE FUNCTION public.read_eve_governance_for_worker()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.to_jsonb(g)
    FROM public.eve_governance_state AS g
   WHERE g.id = 'global';
$$;

CREATE FUNCTION public.record_eve_governance_decision_for_worker(
  p_record JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.eve_run_summaries (
    id, action, target, governance_decision, decision_reason, status,
    state_version, initiated_by_profile_id, accountable_trigger, summary,
    updated_at
  )
  VALUES (
    (p_record ->> 'id')::UUID,
    p_record ->> 'action',
    NULLIF(p_record ->> 'target', ''),
    p_record ->> 'decision',
    p_record ->> 'reason',
    p_record ->> 'status',
    NULLIF(p_record ->> 'stateVersion', '')::BIGINT,
    NULLIF(p_record ->> 'initiatedByProfileId', '')::UUID,
    NULLIF(p_record ->> 'accountableTrigger', ''),
    COALESCE(p_record -> 'summary', '{}'::JSONB),
    pg_catalog.now()
  )
  ON CONFLICT (id) DO UPDATE SET
    action = EXCLUDED.action,
    target = EXCLUDED.target,
    governance_decision = EXCLUDED.governance_decision,
    decision_reason = EXCLUDED.decision_reason,
    status = EXCLUDED.status,
    state_version = EXCLUDED.state_version,
    initiated_by_profile_id = EXCLUDED.initiated_by_profile_id,
    accountable_trigger = EXCLUDED.accountable_trigger,
    summary = EXCLUDED.summary,
    updated_at = EXCLUDED.updated_at;

  RETURN TRUE;
END;
$$;

ALTER FUNCTION public.record_eve_governance_decision_for_worker(JSONB) OWNER TO postgres;

CREATE FUNCTION public.list_due_eve_engineering_monitors(
  p_now TIMESTAMPTZ,
  p_limit INTEGER
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object('tenant_id', d.tenant_id, 'id', d.id)
      ORDER BY d.next_run_at, d.id
    ),
    '[]'::JSONB
  )
    FROM (
      SELECT c.tenant_id, c.id, c.next_run_at
        FROM public.eve_engineering_monitor_configs AS c
       WHERE c.enabled
         AND NOT c.paused
         AND c.next_run_at <= COALESCE(p_now, pg_catalog.now())
         AND (c.lease_expires_at IS NULL OR c.lease_expires_at <= COALESCE(p_now, pg_catalog.now()))
       ORDER BY c.next_run_at, c.id
       LIMIT LEAST(GREATEST(COALESCE(p_limit, 6), 1), 25)
    ) AS d;
$$;

CREATE FUNCTION public.read_eve_notification_worker_context(
  p_notification_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.eve_notification_records AS r
   WHERE r.id = p_notification_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'notification_id', p_notification_id);
  END IF;

  RETURN tenant_guard.read_eve_notification_worker_context(v_tenant, p_notification_id);
END;
$$;

CREATE FUNCTION public.claim_eve_engineering_monitor_for_worker(
  p_expected_tenant_id UUID,
  p_monitor_id TEXT,
  p_now TIMESTAMPTZ,
  p_lease_seconds INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT c.tenant_id INTO v_tenant
    FROM public.eve_engineering_monitor_configs AS c
   WHERE c.tenant_id = p_expected_tenant_id
     AND c.id = p_monitor_id;

  IF v_tenant IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN tenant_guard.claim_eve_engineering_monitor_for_worker(v_tenant, p_monitor_id, p_now, p_lease_seconds);
END;
$$;

CREATE FUNCTION public.release_eve_engineering_monitor_lease_for_worker(
  p_expected_tenant_id UUID,
  p_monitor_id TEXT,
  p_lease_token UUID,
  p_next_run_at TIMESTAMPTZ,
  p_checkpoint TEXT,
  p_error_summary TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT c.tenant_id INTO v_tenant
    FROM public.eve_engineering_monitor_configs AS c
   WHERE c.tenant_id = p_expected_tenant_id
     AND c.id = p_monitor_id;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'stale_eve_engineering_monitor_lease' USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.release_eve_engineering_monitor_lease_for_worker(
    v_tenant, p_monitor_id, p_lease_token, p_next_run_at, p_checkpoint, p_error_summary
  );
END;
$$;

CREATE FUNCTION public.start_eve_engineering_monitor_run_for_worker(
  p_expected_tenant_id UUID,
  p_monitor_id TEXT,
  p_run_id UUID,
  p_session_id TEXT,
  p_policy_version BIGINT,
  p_started_at TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT c.tenant_id INTO v_tenant
    FROM public.eve_engineering_monitor_configs AS c
   WHERE c.tenant_id = p_expected_tenant_id
     AND c.id = p_monitor_id;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'start_eve_engineering_monitor_run_for_worker: monitor not found'
      USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.start_eve_engineering_monitor_run_for_worker(
    v_tenant, p_monitor_id, p_run_id, p_session_id, p_policy_version, p_started_at
  );
END;
$$;

CREATE FUNCTION public.finish_eve_engineering_monitor_run_for_worker(
  p_run_id UUID,
  p_status TEXT,
  p_finding_count INTEGER,
  p_completed_at TIMESTAMPTZ,
  p_reason TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.eve_engineering_monitor_runs AS r
   WHERE r.id = p_run_id;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'finish_eve_engineering_monitor_run_for_worker: run not found'
      USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.finish_eve_engineering_monitor_run_for_worker(
    v_tenant, p_run_id, p_status, p_finding_count, p_completed_at, p_reason
  );
END;
$$;

CREATE FUNCTION public.record_eve_engineering_finding_outcome_for_worker(
  p_finding_id UUID,
  p_outcome JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT f.tenant_id INTO v_tenant
    FROM public.eve_engineering_findings AS f
   WHERE f.id = p_finding_id;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'record_eve_engineering_finding_outcome_for_worker: finding not found'
      USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.record_eve_engineering_finding_outcome_for_worker(
    v_tenant, p_finding_id, p_outcome
  );
END;
$$;

REVOKE ALL ON FUNCTION
  public.create_eve_admin_memory_entry(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, UUID),
  public.update_eve_admin_memory_entry(UUID, UUID, BIGINT, TEXT, TEXT, TEXT, UUID),
  public.delete_eve_admin_memory_entry(UUID, UUID, BIGINT, UUID),
  public.set_eve_admin_memory_auto_save_setting(UUID, TEXT, BOOLEAN, UUID),
  public.consult_eve_policy_for_session(UUID, TEXT, TEXT, UUID, UUID, UUID),
  public.consult_eve_runtime_budget_for_session(UUID, TEXT, TEXT, UUID, UUID, TEXT),
  public.request_eve_policy_approval_for_session(UUID, TEXT, TEXT, UUID),
  public.decide_eve_policy_approval_for_session(UUID, UUID, BOOLEAN, TEXT, UUID),
  public.append_eve_audit_event_for_session(UUID, JSONB),
  public.read_eve_governance_snapshot_for_session(UUID),
  public.read_eve_approval_policy_catalog_for_session(UUID),
  public.read_eve_retention_categories_for_session(UUID),
  public.record_eve_governance_decision_for_session(UUID, JSONB),
  public.read_eve_model_policy_catalog(UUID, INTEGER),
  public.read_eve_model_policy_by_id(UUID, UUID),
  public.create_eve_model_policy_draft_for_session(UUID, JSONB, TEXT, UUID),
  public.evaluate_eve_model_policy_draft_for_session(UUID, UUID, TEXT, TEXT, JSONB, UUID),
  public.activate_eve_model_policy_for_session(UUID, UUID, UUID, UUID),
  public.rollback_eve_model_policy_for_session(UUID, UUID, UUID),
  public.apply_eve_model_budget_override_for_session(UUID, UUID, UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID),
  public.claim_eve_session_ownership_for_session(UUID, TEXT, TEXT),
  public.assert_eve_session_ownership_for_session(UUID, TEXT),
  public.append_eve_shared_context_claim_for_session(UUID, JSONB, JSONB),
  public.resolve_eve_shared_context_conflict_for_session(UUID, JSONB),
  public.set_eve_kill_switch_for_operator(UUID, TEXT, BOOLEAN, BIGINT, UUID, TEXT),
  public.read_eve_governance_view_for_operator(UUID),
  public.attest_eve_launch_runtime_for_operator(UUID, UUID, JSONB),
  public.platform_create_eve_model_policy_draft(UUID, JSONB, TEXT, UUID),
  public.platform_evaluate_eve_model_policy_draft(UUID, UUID, TEXT, TEXT, JSONB, UUID),
  public.platform_activate_eve_model_policy(UUID, UUID, UUID, UUID),
  public.platform_rollback_eve_model_policy(UUID, UUID, UUID),
  public.platform_apply_eve_model_budget_override(UUID, UUID, UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID),
  public.platform_eve_retention_list_expired_artifacts(INTEGER),
  public.platform_eve_retention_claim_artifact(UUID),
  public.platform_eve_retention_release_artifact(UUID, TIMESTAMPTZ),
  public.platform_eve_retention_finalize_artifact(UUID),
  public.platform_eve_retention_list_expired_records(INTEGER),
  public.platform_eve_retention_expire_audit_event(UUID),
  public.platform_eve_retention_expire_run_summary(UUID),
  public.platform_eve_retention_expire_unowned(INTEGER),
  public.platform_eve_retention_list_expired_notifications(INTEGER),
  public.platform_eve_retention_expire_notification(UUID),
  public.platform_eve_retention_list_expired_manifests(INTEGER),
  public.platform_eve_retention_expire_manifest(UUID),
  public.read_eve_governance_for_worker(),
  public.record_eve_governance_decision_for_worker(JSONB),
  public.list_due_eve_engineering_monitors(TIMESTAMPTZ, INTEGER),
  public.read_eve_notification_worker_context(UUID),
  public.claim_eve_engineering_monitor_for_worker(UUID, TEXT, TIMESTAMPTZ, INTEGER),
  public.release_eve_engineering_monitor_lease_for_worker(UUID, TEXT, UUID, TIMESTAMPTZ, TEXT, TEXT),
  public.start_eve_engineering_monitor_run_for_worker(UUID, TEXT, UUID, TEXT, BIGINT, TIMESTAMPTZ),
  public.finish_eve_engineering_monitor_run_for_worker(UUID, TEXT, INTEGER, TIMESTAMPTZ, TEXT),
  public.record_eve_engineering_finding_outcome_for_worker(UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.create_eve_admin_memory_entry(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, UUID),
  public.update_eve_admin_memory_entry(UUID, UUID, BIGINT, TEXT, TEXT, TEXT, UUID),
  public.delete_eve_admin_memory_entry(UUID, UUID, BIGINT, UUID),
  public.set_eve_admin_memory_auto_save_setting(UUID, TEXT, BOOLEAN, UUID),
  public.consult_eve_policy_for_session(UUID, TEXT, TEXT, UUID, UUID, UUID),
  public.consult_eve_runtime_budget_for_session(UUID, TEXT, TEXT, UUID, UUID, TEXT),
  public.request_eve_policy_approval_for_session(UUID, TEXT, TEXT, UUID),
  public.decide_eve_policy_approval_for_session(UUID, UUID, BOOLEAN, TEXT, UUID),
  public.append_eve_audit_event_for_session(UUID, JSONB),
  public.read_eve_governance_snapshot_for_session(UUID),
  public.read_eve_approval_policy_catalog_for_session(UUID),
  public.read_eve_retention_categories_for_session(UUID),
  public.record_eve_governance_decision_for_session(UUID, JSONB),
  public.read_eve_model_policy_catalog(UUID, INTEGER),
  public.read_eve_model_policy_by_id(UUID, UUID),
  public.create_eve_model_policy_draft_for_session(UUID, JSONB, TEXT, UUID),
  public.evaluate_eve_model_policy_draft_for_session(UUID, UUID, TEXT, TEXT, JSONB, UUID),
  public.activate_eve_model_policy_for_session(UUID, UUID, UUID, UUID),
  public.rollback_eve_model_policy_for_session(UUID, UUID, UUID),
  public.apply_eve_model_budget_override_for_session(UUID, UUID, UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID),
  public.claim_eve_session_ownership_for_session(UUID, TEXT, TEXT),
  public.assert_eve_session_ownership_for_session(UUID, TEXT),
  public.append_eve_shared_context_claim_for_session(UUID, JSONB, JSONB),
  public.resolve_eve_shared_context_conflict_for_session(UUID, JSONB),
  public.set_eve_kill_switch_for_operator(UUID, TEXT, BOOLEAN, BIGINT, UUID, TEXT),
  public.read_eve_governance_view_for_operator(UUID),
  public.attest_eve_launch_runtime_for_operator(UUID, UUID, JSONB),
  public.platform_create_eve_model_policy_draft(UUID, JSONB, TEXT, UUID),
  public.platform_evaluate_eve_model_policy_draft(UUID, UUID, TEXT, TEXT, JSONB, UUID),
  public.platform_activate_eve_model_policy(UUID, UUID, UUID, UUID),
  public.platform_rollback_eve_model_policy(UUID, UUID, UUID),
  public.platform_apply_eve_model_budget_override(UUID, UUID, UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID),
  public.platform_eve_retention_list_expired_artifacts(INTEGER),
  public.platform_eve_retention_claim_artifact(UUID),
  public.platform_eve_retention_release_artifact(UUID, TIMESTAMPTZ),
  public.platform_eve_retention_finalize_artifact(UUID),
  public.platform_eve_retention_list_expired_records(INTEGER),
  public.platform_eve_retention_expire_audit_event(UUID),
  public.platform_eve_retention_expire_run_summary(UUID),
  public.platform_eve_retention_expire_unowned(INTEGER),
  public.platform_eve_retention_list_expired_notifications(INTEGER),
  public.platform_eve_retention_expire_notification(UUID),
  public.platform_eve_retention_list_expired_manifests(INTEGER),
  public.platform_eve_retention_expire_manifest(UUID)
  TO authenticated;

GRANT EXECUTE ON FUNCTION
  public.read_eve_governance_for_worker(),
  public.record_eve_governance_decision_for_worker(JSONB),
  public.list_due_eve_engineering_monitors(TIMESTAMPTZ, INTEGER),
  public.read_eve_notification_worker_context(UUID),
  public.claim_eve_engineering_monitor_for_worker(UUID, TEXT, TIMESTAMPTZ, INTEGER),
  public.release_eve_engineering_monitor_lease_for_worker(UUID, TEXT, UUID, TIMESTAMPTZ, TEXT, TEXT),
  public.start_eve_engineering_monitor_run_for_worker(UUID, TEXT, UUID, TEXT, BIGINT, TIMESTAMPTZ),
  public.finish_eve_engineering_monitor_run_for_worker(UUID, TEXT, INTEGER, TIMESTAMPTZ, TEXT),
  public.record_eve_engineering_finding_outcome_for_worker(UUID, JSONB)
  TO service_role;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
